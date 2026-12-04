import { FastifyInstance } from 'fastify';
import type { PreferenceService } from '../../preferences/preferenceService';
import { validatePreferenceUpdate } from '../validators/preferenceValidators';

export function registerPreferencesRoutes(
  app: FastifyInstance,
  preferenceService: PreferenceService,
): void {
  app.get<{ Params: { userId: string } }>(
    '/api/v1/users/:userId/preferences',
    async (request, reply) => {
      const prefs = await preferenceService.getPreferences(request.params.userId);
      return reply.status(200).send(prefs);
    },
  );

  app.put<{ Params: { userId: string } }>(
    '/api/v1/users/:userId/preferences',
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
