import type { Knex } from 'knex';
import type { NotificationStatus } from '../../database/models/types';
import { ConflictError } from '../../utils/errors';

const LEGAL_TRANSITIONS: Record<NotificationStatus, NotificationStatus[]> = {
  CREATED: ['ENRICHED', 'CAPPED', 'QUIET', 'DND', 'FAILED'],
  ENRICHED: ['ROUTED', 'CAPPED', 'QUIET', 'DND', 'FAILED'],
  ROUTED: ['QUEUED', 'CAPPED', 'QUIET', 'DND', 'FAILED'],
  QUEUED: ['SENT', 'CAPPED', 'QUIET', 'DND', 'FAILED', 'RETRYING', 'DLQ'],
  SENT: ['DELIVERED', 'BOUNCED', 'FAILED', 'RETRYING'],
  DELIVERED: ['READ'],
  READ: [],
  CAPPED: ['QUEUED', 'QUIET', 'FAILED'],
  QUIET: ['QUEUED', 'FAILED'],
  DND: [],
  RETRYING: ['SENT', 'FAILED', 'DLQ'],
  FAILED: ['RETRYING', 'DLQ'],
  BOUNCED: ['DLQ'],
  DLQ: ['QUEUED'],
};

export function isValidTransition(from: NotificationStatus, to: NotificationStatus): boolean {
  return LEGAL_TRANSITIONS[from]?.includes(to) ?? false;
}

export class NotificationStateMachine {
  constructor(private readonly db: Knex) {}

  public async recordInitialCreation(params: {
    notificationId: string;
    createdAt: Date;
    actor: string;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    await this.db('notification_state_log').insert({
      notification_id: params.notificationId,
      notification_created_at: params.createdAt,
      from_status: null,
      to_status: 'CREATED',
      actor: params.actor,
      metadata: params.metadata ?? null,
    });
  }

  public async transition(params: {
    notificationId: string;
    notificationCreatedAt: Date;
    fromStatus: NotificationStatus;
    toStatus: NotificationStatus;
    actor: string;
    metadata?: Record<string, unknown>;
    extraUpdates?: Record<string, unknown>;
  }): Promise<void> {
    if (!isValidTransition(params.fromStatus, params.toStatus)) {
      throw new ConflictError(
        `Invalid notification state transition: ${params.fromStatus} -> ${params.toStatus}`,
      );
    }

    await this.db.transaction(async (trx) => {
      const updatedCount = await trx('notifications')
        .where({
          id: params.notificationId,
          created_at: params.notificationCreatedAt,
          status: params.fromStatus,
        })
        .update({
          status: params.toStatus,
          updated_at: new Date(),
          ...(params.extraUpdates ?? {}),
        });

      if (updatedCount === 0) {
        throw new ConflictError(
          `Concurrent state mismatch for notification ${params.notificationId} expected=${params.fromStatus}`,
        );
      }

      await trx('notification_state_log').insert({
        notification_id: params.notificationId,
        notification_created_at: params.notificationCreatedAt,
        from_status: params.fromStatus,
        to_status: params.toStatus,
        actor: params.actor,
        metadata: params.metadata ?? null,
      });
    });
  }
}
