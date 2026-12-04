import { FastifyInstance } from 'fastify';
import { validateIngestEvent } from '../../events/validators/event.validator';
import type { NotificationPipelineEngine } from '../../notifications/engine/enrichmentPipeline';

export function registerEventsRoutes(
  app: FastifyInstance,
  pipeline: NotificationPipelineEngine,
): void {
  app.post('/api/v1/events', async (request, reply) => {
    const validated = validateIngestEvent(request.body);
    const result = await pipeline.ingestEvent(validated);
    return reply.status(202).send({
      notification_id: result.notification_id,
      event_id: result.event_id,
      status: result.status,
      channels_targeted: result.channels_targeted,
      estimated_delivery_ms: result.estimated_delivery_ms,
      created_at: result.created_at,
    });
  });
}
