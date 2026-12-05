import type Redis from 'ioredis';
import { getEnv } from '../../config/env';
import type { EventCode } from '../../events/taxonomy';
import { getEventDefinition } from '../../events/taxonomy';
import { logger } from '../../utils/logger';

export type BudgetAction = 'ALLOW' | 'CONVERT_TO_DIGEST' | 'BUDGET_EXHAUSTED';

export interface NotificationBudgetEvaluation {
  allowed: boolean;
  action: BudgetAction;
  cost: number;
  dailyBudget: number;
  spentBudget: number;
  remainingBudget: number;
  bypassed: boolean;
  reason?: string;
}

export interface DigestQueueEntry {
  notification_id: string;
  event_type: EventCode;
  priority: number;
  queued_at: string;
}

/**
 * Slack-style Notification Budget (Section C6.3):
 * - Default allowance: 15 units/user/day (env DAILY_NOTIFICATION_BUDGET)
 * - Priority cost schedule:
 *   CRITICAL (priority <= 1) or regulatory mandate: 0 (always delivered, bypasses budget)
 *   HIGH (priority === 2): 3
 *   MEDIUM (priority === 3): 2
 *   LOW (priority >= 4): 1
 * - On budget exhaustion, eligible MEDIUM and LOW notifications convert into digests
 *   rather than being silently dropped.
 */
export class NotificationBudgetService {
  private readonly fallbackSpent = new Map<string, number>();
  private readonly fallbackDigests = new Map<string, DigestQueueEntry[]>();
  private readonly dailyBudget: number;

  constructor(
    private readonly redis: Redis | null,
    dailyBudget?: number,
  ) {
    this.dailyBudget = dailyBudget ?? getEnv().DAILY_NOTIFICATION_BUDGET;
  }

  public getCostForPriority(priority: number, isRegulatoryMandate = false): number {
    if (priority <= 1 || isRegulatoryMandate) return 0;
    if (priority === 2) return 3;
    if (priority === 3) return 2;
    return 1;
  }

  private getDateKey(now: Date): string {
    return now.toISOString().slice(0, 10);
  }

  public async getSpentBudget(userId: string, now = new Date()): Promise<number> {
    const key = `budget:user:${userId}:${this.getDateKey(now)}`;
    if (this.redis) {
      try {
        const val = await this.redis.get(key);
        return val ? Number(val) : 0;
      } catch (err) {
        logger.warn({ err }, 'Redis read failed for notification budget; using memory fallback');
      }
    }
    return this.fallbackSpent.get(key) ?? 0;
  }

  public async evaluateAndConsume(params: {
    userId: string;
    notificationId: string;
    eventType: EventCode;
    priority?: number;
    now?: Date;
  }): Promise<NotificationBudgetEvaluation> {
    const def = getEventDefinition(params.eventType);
    const priority = params.priority ?? def.priority;
    const cost = this.getCostForPriority(priority, def.is_regulatory_mandate);
    const now = params.now ?? new Date();
    const dateKey = this.getDateKey(now);
    const spentKey = `budget:user:${params.userId}:${dateKey}`;

    const currentSpent = await this.getSpentBudget(params.userId, now);

    // CRITICAL and regulatory notifications cost 0 and never get blocked by budget
    if (cost === 0) {
      return {
        allowed: true,
        action: 'ALLOW',
        cost: 0,
        dailyBudget: this.dailyBudget,
        spentBudget: currentSpent,
        remainingBudget: Math.max(0, this.dailyBudget - currentSpent),
        bypassed: true,
        reason: priority <= 1 ? 'CRITICAL_ZERO_COST_BYPASS' : 'REGULATORY_ZERO_COST_BYPASS',
      };
    }

    if (currentSpent + cost <= this.dailyBudget) {
      const nextSpent = await this.incrementSpent(spentKey, cost);
      return {
        allowed: true,
        action: 'ALLOW',
        cost,
        dailyBudget: this.dailyBudget,
        spentBudget: nextSpent,
        remainingBudget: Math.max(0, this.dailyBudget - nextSpent),
        bypassed: false,
      };
    }

    // Budget exhausted: convert eligible MEDIUM (3) and LOW (5) events to digest
    if (priority >= 3) {
      await this.enqueueDigest(params.userId, dateKey, {
        notification_id: params.notificationId,
        event_type: params.eventType,
        priority,
        queued_at: now.toISOString(),
      });
      return {
        allowed: false,
        action: 'CONVERT_TO_DIGEST',
        cost,
        dailyBudget: this.dailyBudget,
        spentBudget: currentSpent,
        remainingBudget: Math.max(0, this.dailyBudget - currentSpent),
        bypassed: false,
        reason: 'BUDGET_EXHAUSTED_DIGEST',
      };
    }

    // Non-regulatory HIGH notification when remaining budget < 3
    return {
      allowed: false,
      action: 'BUDGET_EXHAUSTED',
      cost,
      dailyBudget: this.dailyBudget,
      spentBudget: currentSpent,
      remainingBudget: Math.max(0, this.dailyBudget - currentSpent),
      bypassed: false,
      reason: 'BUDGET_EXHAUSTED',
    };
  }

  public async getDigestQueue(userId: string, now = new Date()): Promise<DigestQueueEntry[]> {
    const key = `budget:digest:${userId}:${this.getDateKey(now)}`;
    if (this.redis) {
      try {
        const entries = await this.redis.lrange(key, 0, -1);
        return entries.map((e) => JSON.parse(e) as DigestQueueEntry);
      } catch {
        // Fallback to in-memory digest queue
      }
    }
    return [...(this.fallbackDigests.get(key) ?? [])];
  }

  private async incrementSpent(spentKey: string, cost: number): Promise<number> {
    if (this.redis) {
      try {
        const nextVal = await this.redis.incrby(spentKey, cost);
        await this.redis.expire(spentKey, 86400);
        return nextVal;
      } catch (err) {
        logger.warn(
          { err },
          'Redis increment failed for notification budget; using memory fallback',
        );
      }
    }
    const next = (this.fallbackSpent.get(spentKey) ?? 0) + cost;
    this.fallbackSpent.set(spentKey, next);
    if (this.fallbackSpent.size > 10000) {
      const oldest = this.fallbackSpent.keys().next().value;
      if (oldest) this.fallbackSpent.delete(oldest);
    }
    return next;
  }

  private async enqueueDigest(
    userId: string,
    dateKey: string,
    entry: DigestQueueEntry,
  ): Promise<void> {
    const key = `budget:digest:${userId}:${dateKey}`;
    if (this.redis) {
      try {
        await this.redis.rpush(key, JSON.stringify(entry));
        await this.redis.expire(key, 86400);
        return;
      } catch (err) {
        logger.warn({ err }, 'Redis digest enqueue failed; retaining in memory fallback');
      }
    }
    const list = this.fallbackDigests.get(key) ?? [];
    list.push(entry);
    this.fallbackDigests.set(key, list);
    if (this.fallbackDigests.size > 10000) {
      const oldest = this.fallbackDigests.keys().next().value;
      if (oldest) this.fallbackDigests.delete(oldest);
    }
  }
}
