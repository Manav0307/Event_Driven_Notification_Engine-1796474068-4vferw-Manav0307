import { FastifyReply, FastifyRequest } from 'fastify';
import type Redis from 'ioredis';
import { AppError } from '../../utils/errors';

/**
 * Atomic Sliding-Window Rate Limiter using Redis ZSET (Section A10.1C).
 * Prevents burst attacks at window boundaries.
 */
const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, '-inf', now - windowMs)
local count = redis.call('ZCARD', key)
if count >= limit then
  return {0, count}
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, windowMs + 1000)
return {1, count + 1}
`;

export interface RateLimitPolicy {
  name: string;
  limit: number;
  windowMs: number;
}

export const RATE_LIMITS = {
  STANDARD_API: { name: 'standard', limit: 100, windowMs: 60_000 },
  WEBHOOK_CALLBACK: { name: 'webhook', limit: 1000, windowMs: 60_000 },
  PREFERENCE_UPDATE: { name: 'preferences', limit: 10, windowMs: 60_000 },
} as const;

export class SlidingWindowRateLimiter {
  private readonly fallbackHits = new Map<string, number[]>();

  constructor(private readonly redis: Redis | null) {}

  public async consume(
    key: string,
    policy: RateLimitPolicy,
    nowMs = Date.now(),
  ): Promise<{
    allowed: boolean;
    remaining: number;
  }> {
    if (this.redis) {
      try {
        const res = (await this.redis.eval(
          SLIDING_WINDOW_LUA,
          1,
          `rl:${policy.name}:${key}`,
          String(nowMs),
          String(policy.windowMs),
          String(policy.limit),
          `${nowMs}:${Math.random().toString(36).slice(2, 8)}`,
        )) as [number, number];
        return {
          allowed: res[0] === 1,
          remaining: Math.max(0, policy.limit - res[1]),
        };
      } catch {
        // Fallback to local memory if Redis is unreachable
      }
    }

    const memKey = `${policy.name}:${key}`;
    const cutoff = nowMs - policy.windowMs;
    const hits = (this.fallbackHits.get(memKey) ?? []).filter((t) => t > cutoff);
    if (hits.length >= policy.limit) {
      this.fallbackHits.set(memKey, hits);
      return { allowed: false, remaining: 0 };
    }
    hits.push(nowMs);
    this.fallbackHits.set(memKey, hits);
    return { allowed: true, remaining: Math.max(0, policy.limit - hits.length) };
  }
}

export function rateLimitHook(limiter: SlidingWindowRateLimiter, policy: RateLimitPolicy) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const subject = request.authUser?.sub ?? request.ip ?? 'anonymous';
    const { allowed, remaining } = await limiter.consume(subject, policy);
    reply.header('X-RateLimit-Limit', String(policy.limit));
    reply.header('X-RateLimit-Remaining', String(remaining));
    if (!allowed) {
      throw new AppError(
        `Rate limit exceeded (${policy.limit} requests/${policy.windowMs / 1000}s)`,
        429,
        'RATE_LIMIT_EXCEEDED',
      );
    }
  };
}
