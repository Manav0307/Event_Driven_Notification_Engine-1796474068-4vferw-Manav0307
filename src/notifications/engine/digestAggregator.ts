import type Redis from 'ioredis';
import type { EventCode } from '../../events/taxonomy';
import { logger } from '../../utils/logger';

export interface DigestBatchItem {
  notification_id: string;
  event_type: EventCode;
  reason: string;
  queued_at: string;
}

export interface DigestPushBatch {
  user_id: string;
  channel: 'push';
  count: number;
  title: string;
  body: string;
  event_types: EventCode[];
  notification_ids: string[];
  created_at: string;
}

/**
 * Appendix B Digest Aggregator (Page 68):
 * Collects capped/deferred non-critical notifications per user and batches 3+
 * items into a single summarised digest push notification.
 */
export class DigestAggregatorService {
  private readonly fallbackQueues = new Map<string, DigestBatchItem[]>();

  constructor(
    private readonly redis: Redis | null,
    private readonly threshold = 3,
  ) {}

  private key(userId: string): string {
    return `digest:batch:${userId}`;
  }

  public async enqueue(userId: string, item: DigestBatchItem): Promise<number> {
    const k = this.key(userId);
    if (this.redis) {
      try {
        const len = await this.redis.rpush(k, JSON.stringify(item));
        await this.redis.expire(k, 86400);
        return len;
      } catch (err) {
        logger.warn({ err }, 'Redis digest batch enqueue failed; using memory fallback');
      }
    }

    const list = this.fallbackQueues.get(k) ?? [];
    list.push(item);
    this.fallbackQueues.set(k, list);
    if (this.fallbackQueues.size > 10000) {
      const oldest = this.fallbackQueues.keys().next().value;
      if (oldest) this.fallbackQueues.delete(oldest);
    }
    return list.length;
  }

  public async getQueuedItems(userId: string): Promise<DigestBatchItem[]> {
    const k = this.key(userId);
    if (this.redis) {
      try {
        const raw = await this.redis.lrange(k, 0, -1);
        if (raw.length > 0) {
          return raw.map((r) => JSON.parse(r) as DigestBatchItem);
        }
      } catch {
        // Fallback to in-memory
      }
    }
    return [...(this.fallbackQueues.get(k) ?? [])];
  }

  public async buildDigestPushIfReady(userId: string): Promise<DigestPushBatch | null> {
    const items = await this.getQueuedItems(userId);
    if (items.length < this.threshold) {
      return null;
    }

    const k = this.key(userId);
    if (this.redis) {
      await this.redis.del(k).catch(() => undefined);
    }
    this.fallbackQueues.delete(k);

    const uniqueTypes = Array.from(new Set(items.map((i) => i.event_type)));
    return {
      user_id: userId,
      channel: 'push',
      count: items.length,
      title: `Zetheta Wealth Digest: ${items.length} updates`,
      body: `You have ${items.length} batched notifications (${uniqueTypes.join(', ')}). Tap to review.`,
      event_types: uniqueTypes,
      notification_ids: items.map((i) => i.notification_id),
      created_at: new Date().toISOString(),
    };
  }
}
