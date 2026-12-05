import { FastifyInstance } from 'fastify';
import type { RetryAndDlqService } from '../../delivery/retry/retryService';
import { AuthService, requireAuth } from '../middleware/authMiddleware';
import { RATE_LIMITS, rateLimitHook, SlidingWindowRateLimiter } from '../middleware/rateLimiter';

export function registerDlqRoutes(
  app: FastifyInstance,
  retryAndDlq: RetryAndDlqService,
  authService?: AuthService,
  rateLimiter?: SlidingWindowRateLimiter,
): void {
  const readPreHandler = [
    ...(authService ? [requireAuth(authService, ['ADMIN', 'OPERATOR'])] : []),
    ...(rateLimiter ? [rateLimitHook(rateLimiter, RATE_LIMITS.STANDARD_API)] : []),
  ];

  const writePreHandler = [
    ...(authService ? [requireAuth(authService, ['ADMIN'])] : []),
    ...(rateLimiter ? [rateLimitHook(rateLimiter, RATE_LIMITS.STANDARD_API)] : []),
  ];

  app.get<{
    Querystring: { resolved?: string; classification?: string; reason?: string; limit?: string };
  }>('/api/v1/dlq', { preHandler: readPreHandler }, async (request, reply) => {
    const entries = await retryAndDlq.listDlqEntries({
      resolved:
        request.query.resolved === 'true'
          ? true
          : request.query.resolved === 'false'
            ? false
            : undefined,
      classification: request.query.classification,
      reason: request.query.reason,
      limit: request.query.limit ? Number(request.query.limit) : undefined,
    });
    return reply.status(200).send({ count: entries.length, items: entries });
  });

  app.post<{ Params: { id: string } }>(
    '/api/v1/dlq/:id/retry',
    { preHandler: writePreHandler },
    async (request, reply) => {
      const actor = request.authUser?.sub ?? 'admin_api';
      const result = await retryAndDlq.retryDlqEntry(request.params.id, actor);
      return reply.status(200).send(result);
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/dlq/:id/discard',
    { preHandler: writePreHandler },
    async (request, reply) => {
      const actor = request.authUser?.sub ?? 'admin_api';
      const result = await retryAndDlq.discardDlqEntry(request.params.id, actor);
      return reply.status(200).send(result);
    },
  );
}
