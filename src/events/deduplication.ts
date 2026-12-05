import type Redis from 'ioredis';
import { getEnv } from '../config/env';
import { metricsService } from '../observability/metrics';
import { logger } from '../utils/logger';

export interface DeduplicationResult {
  isDuplicate: boolean;
  key: string;
}

export interface DeduplicationMetricsSnapshot {
  events_received: number;
  events_deduplicated: number;
  events_passed_through: number;
  dedup_rate: number;
  top_duplicate_patterns: Array<{ pattern: string; duplicates: number }>;
  incident_detected: boolean;
  incident_summary: string;
}

export class EventDeduplicator {
  private readonly ttlSeconds: number;
  private localReceived = 0;
  private localDeduplicated = 0;
  private localPassed = 0;
  private readonly localPatterns = new Map<string, number>();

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
    sourceEntityId?: string;
    timestampIso: string;
    windowSeconds?: number;
  }): string {
    if (params.idempotencyKey) {
      return `dedup:evt:${params.idempotencyKey}`;
    }
    const windowMs = (params.windowSeconds ?? 60) * 1000;
    const bucket = Math.floor(new Date(params.timestampIso).getTime() / windowMs);
    const entity = params.sourceEntityId ?? params.userId;
    return `dedup:evt:${params.eventType}:${entity}:${bucket}`;
  }

  public async checkAndMark(key: string, eventType = 'UNKNOWN'): Promise<DeduplicationResult> {
    this.localReceived++;
    if (!this.redis) {
      this.localPassed++;
      return { isDuplicate: false, key };
    }
    try {
      const result = await this.redis.set(key, '1', 'EX', this.ttlSeconds, 'NX');
      const isDuplicate = result !== 'OK';
      if (isDuplicate) {
        this.localDeduplicated++;
        this.localPatterns.set(key, (this.localPatterns.get(key) ?? 0) + 1);
        metricsService.eventsDeduplicatedTotal.inc({ event_type: eventType });
        await this.redis.hincrby('dedup:stats', 'deduplicated', 1).catch(() => undefined);
        await this.redis.hincrby('dedup:patterns', key, 1).catch(() => undefined);
      } else {
        this.localPassed++;
        await this.redis.hincrby('dedup:stats', 'passed', 1).catch(() => undefined);
      }
      await this.redis.hincrby('dedup:stats', 'received', 1).catch(() => undefined);

      return { isDuplicate, key };
    } catch (err) {
      logger.warn({ err, key }, 'Redis deduplication error; failing open');
      this.localPassed++;
      return { isDuplicate: false, key };
    }
  }

  public generateStormIncidentReport(): DeduplicationMetricsSnapshot {
    const dedupRate =
      this.localReceived > 0
        ? Number((this.localDeduplicated / this.localReceived).toFixed(4))
        : 0;
    const topPatterns = Array.from(this.localPatterns.entries())
      .map(([pattern, duplicates]) => ({ pattern, duplicates }))
      .sort((a, b) => b.duplicates - a.duplicates)
      .slice(0, 10);

    const incidentDetected = this.localDeduplicated >= 50 || dedupRate > 0.25;
    const incidentSummary = incidentDetected
      ? `Notification storm mitigated: blocked ${this.localDeduplicated}/${this.localReceived} duplicate events (${(dedupRate * 100).toFixed(1)}% duplicate rate).`
      : 'Normal deduplication baseline; no notification storm detected.';

    return {
      events_received: this.localReceived,
      events_deduplicated: this.localDeduplicated,
      events_passed_through: this.localPassed,
      dedup_rate: dedupRate,
      top_duplicate_patterns: topPatterns,
      incident_detected: incidentDetected,
      incident_summary: incidentSummary,
    };
  }
}
