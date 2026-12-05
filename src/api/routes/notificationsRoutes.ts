import { FastifyInstance } from 'fastify';
import type { Knex } from 'knex';
import { z } from 'zod';
import type {
  NotificationChannel,
  NotificationRecord,
  NotificationStateLogRecord,
  SupportedLocale,
} from '../../database/models/types';
import { EventCode } from '../../events/taxonomy';
import { payloadSchemas } from '../../events/validators/event.validator';
import { TemplateEngine } from '../../templates/engine/templateEngine';
import { NotFoundError, ValidationError } from '../../utils/errors';

const previewSchema = z
  .object({
    event_type: z.string().min(1),
    user_id: z.string().optional(),
    locale: z.enum(['en', 'hi', 'mr', 'ta', 'te']).default('en'),
    timezone: z.string().default('Asia/Kolkata'),
    full_name: z.string().default('Investor'),
    channels: z
      .array(z.enum(['sms', 'email', 'push', 'whatsapp', 'in_app']))
      .min(1)
      .default(['sms', 'email', 'push']),
    payload: z.record(z.unknown()),
  })
  .strict();

function stripNtfPrefix(rawId: string): string {
  return rawId.startsWith('ntf_') ? rawId.slice(4) : rawId;
}

export function registerNotificationsRoutes(
  app: FastifyInstance,
  db: Knex,
  templateEngine = new TemplateEngine(),
): void {
  app.post('/api/v1/notifications/preview', async (request, reply) => {
    const parsed = previewSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new ValidationError(
        'Notification preview validation failed',
        parsed.error.issues.map((i) => ({ field: i.path.join('.'), error: i.message })),
      );
    }
    const { event_type, locale, timezone, full_name, channels, payload } = parsed.data;
    const schema = payloadSchemas[event_type as EventCode];
    if (!schema) {
      throw new ValidationError('Invalid event_type for preview', [
        { field: 'event_type', error: `Unknown event_type: ${event_type}` },
      ]);
    }
    const payloadCheck = schema.safeParse(payload);
    if (!payloadCheck.success) {
      throw new ValidationError(
        'Notification preview payload validation failed',
        payloadCheck.error.issues.map((i) => ({
          field: `payload.${i.path.join('.')}`,
          error: i.message,
        })),
      );
    }

    const previews: Record<string, unknown> = {};
    for (const ch of channels as NotificationChannel[]) {
      const rendered = templateEngine.renderForChannel({
        eventType: event_type as EventCode,
        channel: ch,
        payload: payloadCheck.data as Record<string, unknown>,
        user: {
          external_user_id: parsed.data.user_id ?? 'preview_user',
          full_name,
          preferred_language: locale as SupportedLocale,
          timezone,
        },
        eventId: 'EVT-PREVIEW',
      });
      previews[ch] = {
        ...rendered,
        ...(ch === 'sms'
          ? { sms_char_count: rendered.body.length, within_160_chars: rendered.body.length <= 160 }
          : {}),
      };
    }

    return reply.status(200).send({
      event_type,
      locale,
      persisted: false,
      previews,
    });
  });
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
