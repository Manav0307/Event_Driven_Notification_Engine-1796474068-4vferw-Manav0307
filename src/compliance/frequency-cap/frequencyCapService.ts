import type Redis from 'ioredis';
import type { NotificationChannel } from '../../database/models/types';
import { EventCode, getEventDefinition } from '../../events/taxonomy';
import { logger } from '../../utils/logger';

export interface FrequencyCapResult {
  allowed: boolean;
  capped_by?: 'global_daily' | 'channel_daily' | 'category_hourly' | 'event_cooldown';
  suggest_weekly_digest: boolean;
  bypassed_reason?: string;
  degraded_mode: boolean;
  retry_after_seconds?: number;
}

export interface FrequencyCapConfig {
  globalDailyMax: number;
  channelDailyLimits: Partial<Record<NotificationChannel, number>>;
  categoryHourlyMax: number;
  cooldownSeconds: number;
  weeklyDigestDailyThreshold: number;
  priceAlertCooldownSeconds?: number;
}

const DEFAULT_CONFIG: FrequencyCapConfig = {
  globalDailyMax: 12,
  channelDailyLimits: {
    sms: 5,
    push: 8,
    email: 3,
  },
  categoryHourlyMax: 3,
  cooldownSeconds: 15 * 60,
  weeklyDigestDailyThreshold: 8,
};

/**
 * Atomic sliding-window check-and-increment Lua script.
 * KEYS: [1]=global24hZset, [2]=channel24hZset, [3]=category1hZset, [4]=cooldownKey, [5]=weekly7dZset
 * ARGV: [1]=nowMs, [2]=uniqueMember, [3]=globalLimit, [4]=channelLimit, [5]=catLimit, [6]=cooldownSec,
 *       [7]=bypassGlobal (0|1), [8]=bypassChannel (0|1), [9]=bypassCat (0|1), [10]=bypassCooldown (0|1)
 */
const ATOMIC_CAP_LUA = `
local now = tonumber(ARGV[1])
local member = ARGV[2]
local globalLimit = tonumber(ARGV[3])
local channelLimit = tonumber(ARGV[4])
local catLimit = tonumber(ARGV[5])
local cooldownSec = tonumber(ARGV[6])
local bypassGlobal = tonumber(ARGV[7])
local bypassChannel = tonumber(ARGV[8])
local bypassCat = tonumber(ARGV[9])
local bypassCooldown = tonumber(ARGV[10])

local dayAgo = now - 86400000
local hourAgo = now - 3600000
local weekAgo = now - 604800000

redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', dayAgo)
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', dayAgo)
redis.call('ZREMRANGEBYSCORE', KEYS[3], '-inf', hourAgo)
redis.call('ZREMRANGEBYSCORE', KEYS[5], '-inf', weekAgo)

if bypassGlobal == 0 then
  local gCount = redis.call('ZCARD', KEYS[1])
  if gCount >= globalLimit then
    return {0, 'global_daily', 3600, redis.call('ZCARD', KEYS[5])}
  end
end

if bypassChannel == 0 and channelLimit > 0 then
  local cCount = redis.call('ZCARD', KEYS[2])
  if cCount >= channelLimit then
    return {0, 'channel_daily', 3600, redis.call('ZCARD', KEYS[5])}
  end
end

if bypassCat == 0 then
  local catCount = redis.call('ZCARD', KEYS[3])
  if catCount >= catLimit then
    return {0, 'category_hourly', 900, redis.call('ZCARD', KEYS[5])}
  end
end

if bypassCooldown == 0 and cooldownSec > 0 then
  local ttl = redis.call('TTL', KEYS[4])
  if ttl > 0 then
    return {0, 'event_cooldown', ttl, redis.call('ZCARD', KEYS[5])}
  end
end

redis.call('ZADD', KEYS[1], now, member)
redis.call('EXPIRE', KEYS[1], 86460)
redis.call('ZADD', KEYS[2], now, member)
redis.call('EXPIRE', KEYS[2], 86460)
redis.call('ZADD', KEYS[3], now, member)
redis.call('EXPIRE', KEYS[3], 3660)
redis.call('ZADD', KEYS[5], now, member)
redis.call('EXPIRE', KEYS[5], 604860)

if cooldownSec > 0 then
  redis.call('SET', KEYS[4], '1', 'EX', cooldownSec)
end

local weekCount = redis.call('ZCARD', KEYS[5])
return {1, 'ok', 0, weekCount}
`;

export class FrequencyCapService {
  private readonly config: FrequencyCapConfig;
  // Local LRU-style fallback store used only if Redis is unavailable (Section A12 Q4)
  private readonly fallbackBuckets = new Map<string, number[]>();

  constructor(
    private readonly redis: Redis | null,
    config: Partial<FrequencyCapConfig> = {},
  ) {
    this.config = {
      ...DEFAULT_CONFIG,
      ...config,
      channelDailyLimits: {
        ...DEFAULT_CONFIG.channelDailyLimits,
        ...(config.channelDailyLimits ?? {}),
      },
    };
  }

  public async checkAndConsume(params: {
    userId: string;
    eventType: EventCode;
    channel: NotificationChannel;
    notificationId: string;
    nowMs?: number;
  }): Promise<FrequencyCapResult> {
    const def = getEventDefinition(params.eventType);
    const nowMs = params.nowMs ?? Date.now();

    const isCritical = def.priority === 1;
    const isRegulatory = def.is_regulatory_mandate;
    const isMarginCall =
      params.eventType === 'RISK-001' ||
      params.eventType === 'RISK-002' ||
      params.eventType === 'RISK-003';

    // Spec Fix (Section A13): Regulatory mandates must also bypass global daily cap
    // so active traders don't miss SEBI-mandated TXNX-001/002 or REGX notifications.
    const bypassGlobal = isCritical || isRegulatory ? 1 : 0;
    const bypassChannel = isCritical || isRegulatory ? 1 : 0;
    const bypassCat = isCritical || isMarginCall ? 1 : 0;
    const bypassCooldown = isCritical || isRegulatory ? 1 : 0;

    const cooldownSec =
      params.eventType === 'MKTX-001' && this.config.priceAlertCooldownSeconds !== undefined
        ? this.config.priceAlertCooldownSeconds
        : this.config.cooldownSeconds;

    const channelLimit = this.config.channelDailyLimits[params.channel] ?? 0;

    if (this.redis) {
      try {
        const keys = [
          `fcap:global:${params.userId}`,
          `fcap:chan:${params.userId}:${params.channel}`,
          `fcap:cat:${params.userId}:${def.category}`,
          `fcap:cool:${params.userId}:${params.eventType}`,
          `fcap:week:${params.userId}`,
        ];
        const result = (await this.redis.eval(
          ATOMIC_CAP_LUA,
          5,
          ...keys,
          String(nowMs),
          `${params.notificationId}:${params.channel}:${nowMs}`,
          String(this.config.globalDailyMax),
          String(channelLimit),
          String(this.config.categoryHourlyMax),
          String(cooldownSec),
          String(bypassGlobal),
          String(bypassChannel),
          String(bypassCat),
          String(bypassCooldown),
        )) as [number, string, number, number];

        const allowed = result[0] === 1;
        const reason = result[1];
        const retryAfter = result[2];
        const weekCount = result[3];

        return {
          allowed,
          capped_by: allowed
            ? undefined
            : (reason as FrequencyCapResult['capped_by']),
          suggest_weekly_digest: weekCount / 7 > this.config.weeklyDigestDailyThreshold,
          bypassed_reason:
            bypassGlobal === 1 ? (isCritical ? 'CRITICAL_EVENT' : 'REGULATORY_MANDATE') : undefined,
          degraded_mode: false,
          retry_after_seconds: allowed ? undefined : retryAfter,
        };
      } catch (err) {
        logger.warn({ err }, 'Redis unavailable for frequency capping; using degraded fallback');
      }
    }

    return this.evaluateDegradedFallback({
      userId: params.userId,
      isCriticalOrRegulatory: isCritical || isRegulatory,
      nowMs,
    });
  }

  private evaluateDegradedFallback(params: {
    userId: string;
    isCriticalOrRegulatory: boolean;
    nowMs: number;
  }): FrequencyCapResult {
    if (params.isCriticalOrRegulatory) {
      return {
        allowed: true,
        suggest_weekly_digest: false,
        bypassed_reason: 'DEGRADED_CRITICAL_BYPASS',
        degraded_mode: true,
      };
    }

    const key = `fb:${params.userId}`;
    const cutoff = params.nowMs - 86400000;
    const recent = (this.fallbackBuckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= this.config.globalDailyMax) {
      this.fallbackBuckets.set(key, recent);
      return {
        allowed: false,
        capped_by: 'global_daily',
        suggest_weekly_digest: false,
        degraded_mode: true,
        retry_after_seconds: 3600,
      };
    }
    recent.push(params.nowMs);
    this.fallbackBuckets.set(key, recent);
    // Bound in-memory map size to prevent unbounded growth during prolonged Redis outages
    if (this.fallbackBuckets.size > 10000) {
      const oldestKey = this.fallbackBuckets.keys().next().value;
      if (oldestKey) {
        this.fallbackBuckets.delete(oldestKey);
      }
    }
    return {
      allowed: true,
      suggest_weekly_digest: false,
      degraded_mode: true,
    };
  }
}
