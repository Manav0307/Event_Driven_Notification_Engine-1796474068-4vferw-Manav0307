import { FastifyInstance } from 'fastify';
import { validateIngestEvent } from '../../events/validators/event.validator';
import type { NotificationPipelineEngine } from '../../notifications/engine/enrichmentPipeline';
import { metricsService } from '../../observability/metrics';
import { AuthService, requireAuth } from '../middleware/authMiddleware';
import { RATE_LIMITS, rateLimitHook, SlidingWindowRateLimiter } from '../middleware/rateLimiter';

export function registerEventsRoutes(
  app: FastifyInstance,
  pipeline: NotificationPipelineEngine,
  authService?: AuthService,
  rateLimiter?: SlidingWindowRateLimiter,
): void {
  const preHandler = [
    ...(authService ? [requireAuth(authService, ['ADMIN', 'SERVICE'])] : []),
    ...(rateLimiter ? [rateLimitHook(rateLimiter, RATE_LIMITS.STANDARD_API)] : []),
  ];

  app.post('/api/v1/events', { preHandler }, async (request, reply) => {
    const validated = validateIngestEvent(request.body);
    metricsService.eventsReceivedTotal.inc({
      event_type: validated.event_type,
      priority: String(validated.priority ?? 0),
    });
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
