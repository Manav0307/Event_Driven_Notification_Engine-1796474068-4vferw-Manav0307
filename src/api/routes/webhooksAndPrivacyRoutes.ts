import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AnalyticsService } from '../../analytics/analyticsService';
import type { PrivacyAndRetentionService } from '../../compliance/privacyService';
import type { DeliveryOrchestrator } from '../../delivery/deliveryOrchestrator';
import { ValidationError } from '../../utils/errors';
import { AuthService, requireAuth } from '../middleware/authMiddleware';
import { RATE_LIMITS, rateLimitHook, SlidingWindowRateLimiter } from '../middleware/rateLimiter';
import { webhookSignatureHook } from '../middleware/webhookAuth';

const dlrSchema = z
  .object({
    external_id: z.string().min(1),
    status: z.enum(['DELIVERED', 'READ', 'BOUNCED', 'FAILED']),
    reason: z.string().optional(),
  })
  .strict();

const tokenSchema = z
  .object({
    subject: z.string().min(1),
    role: z.enum(['ADMIN', 'OPERATOR', 'SERVICE']),
  })
  .strict();

const refreshSchema = z
  .object({
    refresh_token: z.string().min(10),
  })
  .strict();

export function registerWebhooksAndPrivacyRoutes(
  app: FastifyInstance,
  deps: {
    orchestrator?: DeliveryOrchestrator;
    privacyService?: PrivacyAndRetentionService;
    analyticsService?: AnalyticsService;
    authService?: AuthService;
    rateLimiter?: SlidingWindowRateLimiter;
  },
): void {
  if (deps.authService) {
    const authService = deps.authService;
    app.post('/api/v1/auth/token', async (request, reply) => {
      const parsed = tokenSchema.safeParse(request.body);
      if (!parsed.success) {
        throw new ValidationError(
          'Invalid auth token request',
          parsed.error.issues.map((i) => ({ field: i.path.join('.'), error: i.message })),
        );
      }
      return reply
        .status(200)
        .send(authService.issueTokenPair(parsed.data.subject, parsed.data.role));
    });

    app.post('/api/v1/auth/refresh', async (request, reply) => {
      const parsed = refreshSchema.safeParse(request.body);
      if (!parsed.success) {
        throw new ValidationError(
          'Invalid refresh token request',
          parsed.error.issues.map((i) => ({ field: i.path.join('.'), error: i.message })),
        );
      }
      const rotated = await authService.rotateRefreshToken(parsed.data.refresh_token);
      return reply.status(200).send(rotated);
    });
  }

  if (deps.orchestrator) {
    const orchestrator = deps.orchestrator;
    const preHandler = [
      ...(deps.rateLimiter ? [rateLimitHook(deps.rateLimiter, RATE_LIMITS.WEBHOOK_CALLBACK)] : []),
      webhookSignatureHook(),
    ];

    app.post<{ Params: { provider: string } }>(
      '/api/v1/webhooks/dlr/:provider',
      { preHandler },
      async (request, reply) => {
        const parsed = dlrSchema.safeParse(request.body);
        if (!parsed.success) {
          throw new ValidationError(
            'Invalid DLR callback payload',
            parsed.error.issues.map((i) => ({ field: i.path.join('.'), error: i.message })),
          );
        }
        const res = await orchestrator.handleDeliveryReceipt({
          externalId: parsed.data.external_id,
          status: parsed.data.status,
          provider: request.params.provider,
          rawMetadata: parsed.data.reason ? { reason: parsed.data.reason } : undefined,
        });
        return reply.status(200).send(res);
      },
    );
  }

  if (deps.privacyService) {
    const privacyService = deps.privacyService;
    const preHandler = [
      ...(deps.authService ? [requireAuth(deps.authService, ['ADMIN'])] : []),
      ...(deps.rateLimiter ? [rateLimitHook(deps.rateLimiter, RATE_LIMITS.STANDARD_API)] : []),
    ];

    app.delete<{ Params: { userId: string } }>(
      '/api/v1/users/:userId/data',
      { preHandler },
      async (request, reply) => {
        const result = await privacyService.eraseUserData(request.params.userId);
        return reply.status(200).send(result);
      },
    );
  }

  if (deps.analyticsService) {
    const analytics = deps.analyticsService;
    app.get<{ Params: { notificationId: string } }>(
      '/api/v1/track/click/:notificationId',
      async (request, reply) => {
        await analytics.recordClick(request.params.notificationId);
        return reply
          .status(200)
          .send({ tracked: true, notification_id: request.params.notificationId });
      },
    );
  }
}
