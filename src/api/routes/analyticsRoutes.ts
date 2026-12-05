import { FastifyInstance } from 'fastify';
import type { AnalyticsService } from '../../analytics/analyticsService';
import type { EventDeduplicator } from '../../events/deduplication';
import { AuthService, requireAuth } from '../middleware/authMiddleware';
import { RATE_LIMITS, rateLimitHook, SlidingWindowRateLimiter } from '../middleware/rateLimiter';

export function registerAnalyticsRoutes(
  app: FastifyInstance,
  analytics: AnalyticsService,
  authService?: AuthService,
  rateLimiter?: SlidingWindowRateLimiter,
  deduplicator?: EventDeduplicator,
): void {
  const preHandler = [
    ...(authService ? [requireAuth(authService, ['ADMIN', 'OPERATOR'])] : []),
    ...(rateLimiter ? [rateLimitHook(rateLimiter, RATE_LIMITS.STANDARD_API)] : []),
  ];

  app.get<{ Querystring: { period?: string; channel?: string } }>(
    '/api/v1/analytics/delivery-rates',
    { preHandler },
    async (request, reply) => {
      const report = await analytics.getDeliveryRates({
        period: request.query.period,
        channel: request.query.channel,
      });
      return reply.status(200).send(report);
    },
  );

  app.get<{ Querystring: { period?: string } }>(
    '/api/v1/analytics/channel-performance',
    { preHandler },
    async (request, reply) => {
      const data = await analytics.getChannelPerformance(request.query.period);
      return reply.status(200).send(data);
    },
  );

  app.get('/api/v1/analytics/opt-out-trends', { preHandler }, async (_request, reply) => {
    const data = await analytics.getOptOutTrends();
    return reply.status(200).send(data);
  });

  app.get<{ Querystring: { period?: string } }>(
    '/api/v1/analytics/costs',
    { preHandler },
    async (request, reply) => {
      const data = await analytics.getCostBreakdown(request.query.period);
      return reply.status(200).send(data);
    },
  );

  app.get<{ Querystring: { event_type?: string } }>(
    '/api/v1/analytics/languages',
    { preHandler },
    async (request, reply) => {
      const data = await analytics.getLanguageDeliveryBreakdown(request.query.event_type);
      return reply.status(200).send(data);
    },
  );

  if (deduplicator) {
    app.get('/api/v1/analytics/dedup-incidents', { preHandler }, async (_request, reply) => {
      return reply.status(200).send(deduplicator.generateStormIncidentReport());
    });
  }
}
