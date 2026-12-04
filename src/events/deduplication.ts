import type Redis from 'ioredis';
import { getEnv } from '../config/env';
import { logger } from '../utils/logger';

export interface DeduplicationResult {
  isDuplicate: boolean;
  key: string;
}

export class EventDeduplicator {
  private readonly ttlSeconds: number;

  constructor(
    private readonly redis: Redis | null,
    ttlSeconds?: number,
  ) {
    this.ttlSeconds = ttlSeconds ?? getEnv().DEDUP_TTL_SECONDS;
  }

  public buildKey(params: {
    idempotencyKey?: string;
    eventType: string;
    userId: string;
    timestampIso: string;
    windowSeconds?: number;
  }): string {
    if (params.idempotencyKey) {
      return `dedup:evt:${params.idempotencyKey}`;
    }
    const windowMs = (params.windowSeconds ?? 60) * 1000;
    const bucket = Math.floor(new Date(params.timestampIso).getTime() / windowMs);
    return `dedup:evt:${params.eventType}:${params.userId}:${bucket}`;
  }

  public async checkAndMark(key: string): Promise<DeduplicationResult> {
    if (!this.redis) {
      return { isDuplicate: false, key };
    }
    try {
      const result = await this.redis.set(key, '1', 'EX', this.ttlSeconds, 'NX');
      return {
        isDuplicate: result !== 'OK',
        key,
      };
    } catch (err) {
      logger.warn({ err, key }, 'Redis deduplication error; failing open');
      return { isDuplicate: false, key };
    }
  }
}
