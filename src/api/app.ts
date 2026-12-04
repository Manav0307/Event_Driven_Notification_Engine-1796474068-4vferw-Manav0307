import Fastify, { FastifyInstance } from 'fastify';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import type { Knex } from 'knex';
import { globalErrorHandler } from './middleware/errorHandler';
import { registerEventsRoutes } from './routes/eventsRoutes';
import { registerPreferencesRoutes } from './routes/preferencesRoutes';
import { registerNotificationsRoutes } from './routes/notificationsRoutes';
import type { NotificationPipelineEngine } from '../notifications/engine/enrichmentPipeline';
import type { PreferenceService } from '../preferences/preferenceService';

export interface AppDependencies {
  db: Knex;
  pipeline: NotificationPipelineEngine;
  preferenceService: PreferenceService;
}

export async function buildApp(deps: AppDependencies): Promise<FastifyInstance> {
  const app = Fastify({
    logger: false,
    genReqId: () => `req_${Math.random().toString(36).slice(2, 14)}`,
  });

  app.setErrorHandler(globalErrorHandler);

  await app.register(swagger, {
    openapi: {
      info: {
        title: 'WealthBridge Event-Driven Notification Engine API',
        version: '1.0.0',
        description: 'Multi-channel financial notification engine (Part A Phase 1)',
      },
    },
  });

  await app.register(swaggerUi, {
    routePrefix: '/api-docs',
  });

  app.get('/health', async () => {
    return { status: 'ok', service: 'notification-engine', timestamp: new Date().toISOString() };
  });

  registerEventsRoutes(app, deps.pipeline);
  registerPreferencesRoutes(app, deps.preferenceService);
  registerNotificationsRoutes(app, deps.db);

  return app;
}
