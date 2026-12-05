import { FastifyInstance } from 'fastify';
import type { PreferenceService } from '../../preferences/preferenceService';
import { RATE_LIMITS, rateLimitHook, SlidingWindowRateLimiter } from '../middleware/rateLimiter';
import { validatePreferenceUpdate } from '../validators/preferenceValidators';

export function registerPreferencesRoutes(
  app: FastifyInstance,
  preferenceService: PreferenceService,
  rateLimiter?: SlidingWindowRateLimiter,
): void {
  const getPreHandler = rateLimiter
    ? [rateLimitHook(rateLimiter, RATE_LIMITS.STANDARD_API)]
    : [];
  const putPreHandler = rateLimiter
    ? [rateLimitHook(rateLimiter, RATE_LIMITS.PREFERENCE_UPDATE)]
    : [];

  app.get<{ Params: { userId: string } }>(
    '/api/v1/users/:userId/preferences',
    { preHandler: getPreHandler },
    async (request, reply) => {
      const prefs = await preferenceService.getPreferences(request.params.userId);
      return reply.status(200).send(prefs);
    },
  );

  app.put<{ Params: { userId: string } }>(
    '/api/v1/users/:userId/preferences',
    { preHandler: putPreHandler },
    async (request, reply) => {
      const validated = validatePreferenceUpdate(request.body);
      const updated = await preferenceService.updateCategoryPreferences(
        request.params.userId,
        validated,
      );
      return reply.status(200).send(updated);
    },
  );
}
