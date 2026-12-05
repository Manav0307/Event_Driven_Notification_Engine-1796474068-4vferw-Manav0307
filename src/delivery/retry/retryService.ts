import type { Knex } from 'knex';
import type Redis from 'ioredis';
import { v4 as uuidv4 } from 'uuid';
import type { NotificationRecord } from '../../database/models/types';
import { NotificationStateMachine } from '../../notifications/state-machine/stateMachine';
import { metricsService } from '../../observability/metrics';
import { ConflictError, NotFoundError } from '../../utils/errors';
import { logger } from '../../utils/logger';

export interface RetryPolicy {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export type FailureClassification = 'TRANSIENT' | 'PERMANENT' | 'CONFIGURATION_ERROR';

export const PRIORITY_RETRY_POLICIES: Record<number, RetryPolicy> = {
  1: { maxRetries: 10, baseDelayMs: 500, maxDelayMs: 60_000 },
  2: { maxRetries: 5, baseDelayMs: 1000, maxDelayMs: 300_000 },
  3: { maxRetries: 3, baseDelayMs: 5000, maxDelayMs: 1_800_000 },
  5: { maxRetries: 2, baseDelayMs: 30_000, maxDelayMs: 7_200_000 },
};

export function getRetryPolicyForPriority(priority: number): RetryPolicy {
  if (priority <= 1) return PRIORITY_RETRY_POLICIES[1]!;
  if (priority === 2) return PRIORITY_RETRY_POLICIES[2]!;
  if (priority === 3) return PRIORITY_RETRY_POLICIES[3]!;
  return PRIORITY_RETRY_POLICIES[5]!;
}

/**
 * Exponential backoff with jitter (Section A9.1, corrected 1-based attempt exponent):
 * retryDelay = min(baseDelay * 2^(attempt - 1) + randomJitter(0, 1000), maxDelay)
 */
export function calculateRetryDelayMs(
  priority: number,
  attempt: number,
  jitterFn: () => number = () => Math.floor(Math.random() * 1000),
): number {
  const policy = getRetryPolicyForPriority(priority);
  const exp = Math.max(0, attempt - 1);
  const raw = policy.baseDelayMs * Math.pow(2, exp) + jitterFn();
  return Math.min(raw, policy.maxDelayMs);
}

const POP_DUE_RETRIES_LUA = `
local items = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, tonumber(ARGV[2]))
if #items > 0 then
  redis.call('ZREM', KEYS[1], unpack(items))
end
return items
`;

export class RetryAndDlqService {
  private readonly retryZsetKey = 'retry:schedule';
  private readonly stateMachine: NotificationStateMachine;
  private recentSendCount = 0;
  private recentRetryCount = 0;

  constructor(
    private readonly db: Knex,
    private readonly redis: Redis | null,
    private readonly maxRetryBudgetRatio = 0.35,
  ) {
    this.stateMachine = new NotificationStateMachine(db);
  }

  public recordPrimarySend(): void {
    this.recentSendCount++;
    if (this.recentSendCount > 10000) {
      this.recentSendCount = Math.floor(this.recentSendCount / 2);
      this.recentRetryCount = Math.floor(this.recentRetryCount / 2);
    }
  }

  public isRetryBudgetExhausted(): boolean {
    if (this.recentSendCount < 20) return false;
    return this.recentRetryCount / this.recentSendCount > this.maxRetryBudgetRatio;
  }

  public classifyFailure(params: {
    errorCode?: string;
    failureType?: FailureClassification;
    reason: string;
  }): FailureClassification {
    if (params.failureType) return params.failureType;
    const msg = `${params.errorCode ?? ''} ${params.reason}`.toUpperCase();
    if (msg.includes('CONFIG') || msg.includes('PROVIDER_DISABLED') || msg.includes('AUTH')) {
      return 'CONFIGURATION_ERROR';
    }
    if (
      msg.includes('INVALID_') ||
      msg.includes('BOUNCE') ||
      msg.includes('UNREGISTERED') ||
      msg.includes('HTTP_400') ||
      msg.includes('HTTP_404')
    ) {
      return 'PERMANENT';
    }
    return 'TRANSIENT';
  }

  public async handleFailure(params: {
    notification: NotificationRecord;
    provider: string;
    reason: string;
    errorCode?: string;
    failureType?: FailureClassification;
    actor?: string;
  }): Promise<{
    action: 'RETRYING' | 'DLQ';
    nextRetryAt?: Date;
    classification: FailureClassification;
  }> {
    const { notification, provider, reason } = params;
    const classification = this.classifyFailure({
      errorCode: params.errorCode,
      failureType: params.failureType,
      reason,
    });
    const policy = getRetryPolicyForPriority(notification.priority);
    const maxRetries = Math.max(notification.max_retries, policy.maxRetries);
    const nextAttempt = notification.delivery_attempts + 1;

    const budgetExhausted = notification.priority > 1 && this.isRetryBudgetExhausted();

    if (classification === 'TRANSIENT' && nextAttempt <= maxRetries && !budgetExhausted) {
      this.recentRetryCount++;
      const delayMs = calculateRetryDelayMs(notification.priority, nextAttempt);
      const nextRetryAt = new Date(Date.now() + delayMs);

      await this.stateMachine.transition({
        notificationId: notification.id,
        notificationCreatedAt: new Date(notification.created_at),
        fromStatus: notification.status,
        toStatus: 'RETRYING',
        actor: params.actor ?? 'retry_worker',
        metadata: {
          attempt: nextAttempt,
          delay_ms: delayMs,
          next_retry_at: nextRetryAt.toISOString(),
          provider,
          reason,
        },
        extraUpdates: {
          delivery_attempts: nextAttempt,
          next_retry_at: nextRetryAt,
          failed_reason: reason,
          provider,
        },
      });

      metricsService.retryTotal.inc({ attempt: String(nextAttempt), provider });

      if (this.redis) {
        try {
          await this.redis.zadd(
            this.retryZsetKey,
            nextRetryAt.getTime(),
            JSON.stringify({
              notification_id: notification.id,
              created_at: new Date(notification.created_at).toISOString(),
            }),
          );
        } catch (err) {
          logger.warn({ err }, 'Failed to push retry into Redis ZSET');
        }
      }

      return { action: 'RETRYING', nextRetryAt, classification };
    }

    // Move to Dead Letter Queue (DLQ)
    await this.moveToDlq({
      notification,
      provider,
      reason: budgetExhausted ? `Retry budget exceeded: ${reason}` : reason,
      classification,
      attempts: nextAttempt,
      actor: params.actor ?? 'dlq_processor',
    });

    return { action: 'DLQ', classification };
  }

  public async moveToDlq(params: {
    notification: NotificationRecord;
    provider: string;
    reason: string;
    classification: FailureClassification;
    attempts: number;
    actor: string;
  }): Promise<string> {
    const { notification } = params;
    await this.stateMachine.transition({
      notificationId: notification.id,
      notificationCreatedAt: new Date(notification.created_at),
      fromStatus: notification.status,
      toStatus: 'DLQ',
      actor: params.actor,
      metadata: {
        provider: params.provider,
        reason: params.reason,
        classification: params.classification,
      },
      extraUpdates: {
        delivery_attempts: params.attempts,
        failed_reason: params.reason,
        provider: params.provider,
      },
    });

    const dlqId = uuidv4();
    await this.db('dead_letter_queue').insert({
      id: dlqId,
      notification_id: notification.id,
      notification_created_at: new Date(notification.created_at),
      original_event: {
        event_id: notification.event_id,
        event_type: notification.event_type,
        channel: notification.channel,
        priority: notification.priority,
        personalisation_data: notification.personalisation_data,
      },
      failure_reason: params.reason,
      failure_classification: params.classification,
      retry_count: params.attempts,
      last_error: params.reason,
      resolved: false,
    });

    metricsService.dlqDepth.inc();
    return dlqId;
  }

  public async popDueRetries(
    limit = 50,
    nowMs = Date.now(),
  ): Promise<
    Array<{
      notification_id: string;
      created_at: string;
    }>
  > {
    if (!this.redis) return [];
    const items = (await this.redis.eval(
      POP_DUE_RETRIES_LUA,
      1,
      this.retryZsetKey,
      String(nowMs),
      String(limit),
    )) as string[];
    return items.map((raw) => JSON.parse(raw) as { notification_id: string; created_at: string });
  }

  public async listDlqEntries(filters: {
    resolved?: boolean;
    classification?: string;
    reason?: string;
    limit?: number;
  }): Promise<Array<Record<string, unknown>>> {
    let query = this.db('dead_letter_queue');
    if (filters.resolved !== undefined) {
      query = query.where({ resolved: filters.resolved });
    }
    if (filters.classification) {
      query = query.where({ failure_classification: filters.classification });
    }
    if (filters.reason) {
      query = query.where('failure_reason', 'ilike', `%${filters.reason}%`);
    }
    return query.orderBy('created_at', 'desc').limit(filters.limit ?? 50);
  }

  public async retryDlqEntry(
    dlqId: string,
    actor: string,
  ): Promise<{ status: string; notification_id: string }> {
    const entry = await this.db('dead_letter_queue').where({ id: dlqId }).first<
      | {
          id: string;
          notification_id: string;
          notification_created_at: Date;
          resolved: boolean;
        }
      | undefined
    >();
    if (!entry) {
      throw new NotFoundError(`DLQ entry not found: ${dlqId}`);
    }
    if (entry.resolved) {
      throw new ConflictError(`DLQ entry already resolved: ${dlqId}`);
    }

    await this.stateMachine.transition({
      notificationId: entry.notification_id,
      notificationCreatedAt: new Date(entry.notification_created_at),
      fromStatus: 'DLQ',
      toStatus: 'QUEUED',
      actor,
      metadata: { dlq_id: dlqId, action: 'manual_retry' },
      extraUpdates: { delivery_attempts: 0, failed_reason: null },
    });

    await this.db('dead_letter_queue').where({ id: dlqId }).update({
      resolved: true,
      resolved_by: actor,
      resolved_at: new Date(),
      resolution_action: 'retried',
    });
    metricsService.dlqDepth.dec();
    return { status: 'requeued', notification_id: entry.notification_id };
  }

  public async discardDlqEntry(
    dlqId: string,
    actor: string,
  ): Promise<{ status: string; dlq_id: string }> {
    const entry = await this.db('dead_letter_queue').where({ id: dlqId }).first<
      | {
          id: string;
          resolved: boolean;
        }
      | undefined
    >();
    if (!entry) {
      throw new NotFoundError(`DLQ entry not found: ${dlqId}`);
    }
    if (entry.resolved) {
      throw new ConflictError(`DLQ entry already resolved: ${dlqId}`);
    }

    await this.db('dead_letter_queue').where({ id: dlqId }).update({
      resolved: true,
      resolved_by: actor,
      resolved_at: new Date(),
      resolution_action: 'discarded',
    });
    metricsService.dlqDepth.dec();
    return { status: 'discarded', dlq_id: dlqId };
  }
}
