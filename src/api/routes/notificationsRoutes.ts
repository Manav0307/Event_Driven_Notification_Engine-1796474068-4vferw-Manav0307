import { FastifyInstance } from 'fastify';
import type { Knex } from 'knex';
import type {
  NotificationRecord,
  NotificationStateLogRecord,
} from '../../database/models/types';
import { NotFoundError } from '../../utils/errors';

function stripNtfPrefix(rawId: string): string {
  return rawId.startsWith('ntf_') ? rawId.slice(4) : rawId;
}

export function registerNotificationsRoutes(app: FastifyInstance, db: Knex): void {
  app.get<{ Params: { notificationId: string } }>(
    '/api/v1/notifications/:notificationId',
    async (request, reply) => {
      const cleanId = stripNtfPrefix(request.params.notificationId);
      const notification = await db<NotificationRecord>('notifications')
        .where({ id: cleanId })
        .first();

      if (!notification) {
        throw new NotFoundError(`Notification not found: ${request.params.notificationId}`);
      }

      const stateRows = await db<NotificationStateLogRecord>('notification_state_log')
        .where({ notification_id: cleanId })
        .orderBy('created_at', 'asc');

      const userRow = await db('users')
        .where({ id: notification.user_id })
        .first<{ external_user_id: string } | undefined>();

      const latencyMs = notification.delivered_at
        ? new Date(notification.delivered_at).getTime() -
          new Date(notification.created_at).getTime()
        : null;

      return reply.status(200).send({
        notification_id: `ntf_${notification.id}`,
        event_type: notification.event_type,
        user_id: userRow?.external_user_id ?? notification.user_id,
        channel: notification.channel,
        priority: notification.priority,
        status: notification.status,
        template_id: notification.template_id,
        provider: notification.provider,
        external_id: notification.external_id,
        delivery_attempts: notification.delivery_attempts,
        rendered_content: notification.rendered_content,
        state_history: stateRows.map((s) => ({
          status: s.to_status,
          timestamp: new Date(s.created_at).toISOString(),
          actor: s.actor,
          ...(s.metadata ? { metadata: s.metadata } : {}),
        })),
        compliance: (notification.metadata?.compliance as Record<string, unknown>) ?? null,
        cost_paisa: notification.cost_paisa,
        created_at: new Date(notification.created_at).toISOString(),
        delivered_at: notification.delivered_at
          ? new Date(notification.delivered_at).toISOString()
          : null,
        latency_ms: latencyMs,
      });
    },
  );
}
