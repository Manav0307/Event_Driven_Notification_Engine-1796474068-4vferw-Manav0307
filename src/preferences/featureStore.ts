import type Redis from 'ioredis';
import type { NotificationChannel } from '../database/models/types';
import { streamCsvRows } from '../simulation/datasetLoader';

export interface UserFeatureVector {
  user_id: string;
  activity_7d_sessions_per_day: number;
  days_since_last_login: number;
  channel_engagement: Partial<Record<NotificationChannel, number>>;
  product_affinity: {
    equities: number;
    mutual_funds: number;
    derivatives: number;
  };
  risk_tolerance: 'conservative' | 'moderate' | 'aggressive';
  preferred_digest_mode: 'immediate' | 'weekly_digest';
  updated_at: string;
}

export class UserFeatureStore {
  private readonly localCache = new Map<string, UserFeatureVector>();
  private readonly ttlSeconds = 86400 * 7;

  constructor(private readonly redis: Redis | null) {}

  private key(userId: string): string {
    return `fs:user:${userId}`;
  }

  public async setFeatures(vector: UserFeatureVector): Promise<void> {
    this.localCache.set(vector.user_id, vector);
    if (this.redis) {
      try {
        await this.redis.set(
          this.key(vector.user_id),
          JSON.stringify(vector),
          'EX',
          this.ttlSeconds,
        );
      } catch {
        // Fallback retained in localCache
      }
    }
  }

  public async getFeatures(userId: string): Promise<UserFeatureVector | null> {
    if (this.redis) {
      try {
        const raw = await this.redis.get(this.key(userId));
        if (raw) {
          return JSON.parse(raw) as UserFeatureVector;
        }
      } catch {
        // Fallback to localCache
      }
    }
    return this.localCache.get(userId) ?? null;
  }

  /**
   * Groww Feedback Loop (Section C5.2–C5.4):
   * Incrementally updates per-channel engagement score on opens, clicks, or dismissals.
   */
  public async recordUserAction(
    userId: string,
    channel: NotificationChannel,
    action: 'open' | 'click' | 'dismiss',
  ): Promise<UserFeatureVector> {
    const existing = (await this.getFeatures(userId)) ?? {
      user_id: userId,
      activity_7d_sessions_per_day: 1,
      days_since_last_login: 0,
      channel_engagement: {},
      product_affinity: { equities: 0.5, mutual_funds: 0.5, derivatives: 0.1 },
      risk_tolerance: 'moderate' as const,
      preferred_digest_mode: 'immediate' as const,
      updated_at: new Date().toISOString(),
    };

    const currentScore = existing.channel_engagement[channel] ?? 0.4;
    const delta = action === 'click' ? 0.12 : action === 'open' ? 0.06 : -0.1;
    const nextScore = Math.max(0.05, Math.min(1.0, Number((currentScore + delta).toFixed(3))));

    const updated: UserFeatureVector = {
      ...existing,
      channel_engagement: {
        ...existing.channel_engagement,
        [channel]: nextScore,
      },
      updated_at: new Date().toISOString(),
    };
    await this.setFeatures(updated);
    return updated;
  }

  public async hydrateFromProfilesCsv(csvPath: string, limit = 500): Promise<number> {
    let count = 0;
    await streamCsvRows(
      csvPath,
      async (cols) => {
        const userId = cols[0];
        const accountType = cols[8] ?? 'basic';
        const riskProfile = (cols[9] ?? 'moderate') as 'conservative' | 'moderate' | 'aggressive';
        if (!userId) return;

        const isAggressive = riskProfile === 'aggressive';
        const isConservative = riskProfile === 'conservative';

        await this.setFeatures({
          user_id: userId,
          activity_7d_sessions_per_day: isAggressive ? 12 : isConservative ? 0.5 : 3,
          days_since_last_login: accountType === 'basic' && count % 10 === 0 ? 32 : 1,
          channel_engagement: {
            push: isAggressive ? 0.88 : isConservative ? 0.2 : 0.6,
            email: isConservative ? 0.85 : 0.45,
            whatsapp: accountType !== 'basic' ? 0.78 : 0.55,
            sms: 0.65,
            in_app: isAggressive ? 0.9 : 0.4,
          },
          product_affinity: {
            equities: isAggressive ? 0.9 : 0.4,
            mutual_funds: isConservative ? 0.95 : 0.5,
            derivatives: isAggressive ? 0.75 : 0.05,
          },
          risk_tolerance: riskProfile,
          preferred_digest_mode: isConservative ? 'weekly_digest' : 'immediate',
          updated_at: new Date().toISOString(),
        });
        count++;
      },
      limit,
    );
    return count;
  }
}
