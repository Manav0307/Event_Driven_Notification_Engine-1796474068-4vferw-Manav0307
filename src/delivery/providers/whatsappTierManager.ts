import type Redis from 'ioredis';
import { getEnv } from '../../config/env';

export type WhatsAppTier = 1 | 2 | 3 | 4;
export type TemplateQualityRating = 'GREEN' | 'YELLOW' | 'RED';

export const WHATSAPP_TIER_DAILY_USER_LIMITS: Record<WhatsAppTier, number> = {
  1: 1_000,
  2: 10_000,
  3: 100_000,
  4: Number.MAX_SAFE_INTEGER,
};

export interface WhatsAppQuotaCheckResult {
  allowed: boolean;
  tier: WhatsAppTier;
  dailyLimit: number;
  rateLimitPerSec: number;
  qualityRating: TemplateQualityRating;
  reason?: 'RATE_LIMIT_80_PER_SEC' | 'DAILY_TIER_LIMIT_EXCEEDED' | 'TEMPLATE_QUALITY_RED';
}

interface TemplateStats {
  delivered: number;
  read: number;
  blocked: number;
}

export class WhatsAppTierManager {
  private readonly localSecHits = new Map<number, number>();
  private readonly localDailyUsers = new Map<string, Set<string>>();
  private readonly templateStats = new Map<string, TemplateStats>();

  constructor(
    private readonly redis: Redis | null,
    private readonly warmupDailyLimit?: number,
  ) {}

  public getConfiguredTier(): WhatsAppTier {
    const raw = getEnv().WHATSAPP_BUSINESS_TIER;
    if (raw === 1 || raw === 2 || raw === 3 || raw === 4) {
      return raw;
    }
    return 2;
  }

  public getDailyUniqueUserLimit(): number {
    const tierLimit = WHATSAPP_TIER_DAILY_USER_LIMITS[this.getConfiguredTier()];
    if (this.warmupDailyLimit !== undefined) {
      return Math.min(tierLimit, this.warmupDailyLimit);
    }
    return tierLimit;
  }

  public recordTemplateOutcome(
    templateName: string,
    outcome: 'delivered' | 'read' | 'blocked',
  ): void {
    const stats = this.templateStats.get(templateName) ?? {
      delivered: 0,
      read: 0,
      blocked: 0,
    };
    stats[outcome]++;
    this.templateStats.set(templateName, stats);
  }

  public getTemplateQualityRating(templateName: string): TemplateQualityRating {
    const stats = this.templateStats.get(templateName);
    if (!stats || stats.delivered < 10) {
      return 'GREEN';
    }
    const blockRate = stats.blocked / stats.delivered;
    if (blockRate >= 0.05) return 'RED';
    if (blockRate >= 0.02) return 'YELLOW';
    return 'GREEN';
  }

  public async checkAndConsume(params: {
    userId: string;
    templateName: string;
    nowMs?: number;
  }): Promise<WhatsAppQuotaCheckResult> {
    const tier = this.getConfiguredTier();
    const dailyLimit = this.getDailyUniqueUserLimit();
    const rateLimitPerSec = getEnv().WHATSAPP_RATE_LIMIT_PER_SEC;
    const qualityRating = this.getTemplateQualityRating(params.templateName);

    if (qualityRating === 'RED') {
      return {
        allowed: false,
        tier,
        dailyLimit,
        rateLimitPerSec,
        qualityRating,
        reason: 'TEMPLATE_QUALITY_RED',
      };
    }

    const nowMs = params.nowMs ?? Date.now();
    const secBucket = Math.floor(nowMs / 1000);
    const dayKey = new Date(nowMs).toISOString().slice(0, 10);

    if (this.redis) {
      try {
        const rateKey = `wa:rps:${secBucket}`;
        const rps = await this.redis.incr(rateKey);
        if (rps === 1) {
          await this.redis.expire(rateKey, 5);
        }
        if (rps > rateLimitPerSec) {
          return {
            allowed: false,
            tier,
            dailyLimit,
            rateLimitPerSec,
            qualityRating,
            reason: 'RATE_LIMIT_80_PER_SEC',
          };
        }

        const dailySetKey = `wa:daily_users:${dayKey}`;
        const alreadyCounted = await this.redis.sismember(dailySetKey, params.userId);
        if (!alreadyCounted) {
          const currentCount = await this.redis.scard(dailySetKey);
          if (currentCount >= dailyLimit) {
            return {
              allowed: false,
              tier,
              dailyLimit,
              rateLimitPerSec,
              qualityRating,
              reason: 'DAILY_TIER_LIMIT_EXCEEDED',
            };
          }
          await this.redis.sadd(dailySetKey, params.userId);
          await this.redis.expire(dailySetKey, 86400 * 2);
        }

        return {
          allowed: true,
          tier,
          dailyLimit,
          rateLimitPerSec,
          qualityRating,
        };
      } catch {
        // Fall back to in-memory tracking if Redis is unavailable
      }
    }

    const curSecCount = (this.localSecHits.get(secBucket) ?? 0) + 1;
    if (curSecCount > rateLimitPerSec) {
      return {
        allowed: false,
        tier,
        dailyLimit,
        rateLimitPerSec,
        qualityRating,
        reason: 'RATE_LIMIT_80_PER_SEC',
      };
    }
    this.localSecHits.set(secBucket, curSecCount);
    if (this.localSecHits.size > 60) {
      const oldest = this.localSecHits.keys().next().value;
      if (oldest !== undefined) this.localSecHits.delete(oldest);
    }

    let dayUsers = this.localDailyUsers.get(dayKey);
    if (!dayUsers) {
      dayUsers = new Set<string>();
      this.localDailyUsers.set(dayKey, dayUsers);
    }
    if (!dayUsers.has(params.userId) && dayUsers.size >= dailyLimit) {
      return {
        allowed: false,
        tier,
        dailyLimit,
        rateLimitPerSec,
        qualityRating,
        reason: 'DAILY_TIER_LIMIT_EXCEEDED',
      };
    }
    dayUsers.add(params.userId);

    return {
      allowed: true,
      tier,
      dailyLimit,
      rateLimitPerSec,
      qualityRating,
    };
  }
}
