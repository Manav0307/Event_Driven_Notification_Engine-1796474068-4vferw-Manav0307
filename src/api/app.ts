import Fastify, { FastifyInstance } from 'fastify';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import type { Knex } from 'knex';
import type Redis from 'ioredis';
import type { AbTestingService } from '../analytics/abTestingService';
import type { AnalyticsService } from '../analytics/analyticsService';
import type { BusinessImpactService } from '../analytics/businessImpactService';
import type { ComplianceAuditService } from '../compliance/auditService';
import type { PrivacyAndRetentionService } from '../compliance/privacyService';
import type { CircuitBreakerManager } from '../delivery/circuit-breaker/circuitBreaker';
import type { DeliveryOrchestrator } from '../delivery/deliveryOrchestrator';
import type { ProviderRegistry } from '../delivery/providers/providerRegistry';
import type { RetryAndDlqService } from '../delivery/retry/retryService';
import type { EventDeduplicator } from '../events/deduplication';
import type { NotificationPipelineEngine } from '../notifications/engine/enrichmentPipeline';
import { metricsService } from '../observability/metrics';
import { DASHBOARD_HTML } from '../observability/metricsStream';
import type { PreferenceService } from '../preferences/preferenceService';
import { logger } from '../utils/logger';
import { AuthService } from './middleware/authMiddleware';
import { globalErrorHandler } from './middleware/errorHandler';
import { SlidingWindowRateLimiter } from './middleware/rateLimiter';
import { registerAnalyticsRoutes } from './routes/analyticsRoutes';
import { registerComplianceRoutes } from './routes/complianceRoutes';
import { registerDlqRoutes } from './routes/dlqRoutes';
import { registerEventsRoutes } from './routes/eventsRoutes';
import { registerNotificationsRoutes } from './routes/notificationsRoutes';
import { registerPreferencesRoutes } from './routes/preferencesRoutes';
import { registerWebhooksAndPrivacyRoutes } from './routes/webhooksAndPrivacyRoutes';

export interface AppDependencies {
  db: Knex;
  redis?: Redis | null;
  pipeline: NotificationPipelineEngine;
  preferenceService: PreferenceService;
  analyticsService?: AnalyticsService;
  abTestingService?: AbTestingService;
  businessImpactService?: BusinessImpactService;
  complianceAuditService?: ComplianceAuditService;
  deduplicator?: EventDeduplicator;
  retryAndDlq?: RetryAndDlqService;
  orchestrator?: DeliveryOrchestrator;
  privacyService?: PrivacyAndRetentionService;
  providerRegistry?: ProviderRegistry;
  circuitBreakers?: CircuitBreakerManager;
  authService?: AuthService;
  rateLimiter?: SlidingWindowRateLimiter;
  isShuttingDown?: () => boolean;
  healthProbes?: {
    checkDatabase?: () => Promise<boolean>;
    checkRedis?: () => Promise<boolean>;
    checkBrokers?: () => Promise<{ kafka: boolean; rabbitmq: boolean }>;
  };
}

export async function buildApp(deps: AppDependencies): Promise<FastifyInstance> {
  const app = Fastify({
    logger: false,
    genReqId: () => `req_${Math.random().toString(36).slice(2, 14)}`,
  });

  app.setErrorHandler(globalErrorHandler);

  // Day 12: Structured Pino request/response logging middleware
  app.addHook('onRequest', async (request) => {
    (request as unknown as { _startMs: number })._startMs = Date.now();
    logger.debug(
      { req_id: request.id, method: request.method, url: request.url },
      'HTTP request received',
    );
  });

  app.addHook('onResponse', async (request, reply) => {
    const startMs = (request as unknown as { _startMs?: number })._startMs ?? Date.now();
    logger.info(
      {
        req_id: request.id,
        method: request.method,
        url: request.url,
        status_code: reply.statusCode,
        latency_ms: Math.max(0, Date.now() - startMs),
      },
      'HTTP request completed',
    );
  });

  await app.register(swagger, {
    openapi: {
      info: {
        title: 'Zetheta Wealth Event-Driven Notification Engine API',
        version: '2.0.0',
        description:
          'Production-grade multi-channel financial notification engine (Phase 1 & Phase 2)',
      },
    },
  });

  await app.register(swaggerUi, {
    routePrefix: '/api-docs',
  });

  app.get('/health/live', async () => {
    return { status: 'alive', service: 'notification-engine', timestamp: new Date().toISOString() };
  });

  app.get('/health/ready', async (_request, reply) => {
    if (deps.isShuttingDown?.()) {
      return reply.status(503).send({
        status: 'draining',
        dependencies: { postgres: false, redis: false },
        timestamp: new Date().toISOString(),
      });
    }
    const dbOk = deps.healthProbes?.checkDatabase ? await deps.healthProbes.checkDatabase() : true;
    const redisOk = deps.healthProbes?.checkRedis ? await deps.healthProbes.checkRedis() : true;
    const ready = dbOk && redisOk;
    return reply.status(ready ? 200 : 503).send({
      status: ready ? 'ready' : 'degraded',
      dependencies: { postgres: dbOk, redis: redisOk },
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/health', async (_request, reply) => {
    const dbOk = deps.healthProbes?.checkDatabase ? await deps.healthProbes.checkDatabase() : true;
    const redisOk = deps.healthProbes?.checkRedis ? await deps.healthProbes.checkRedis() : true;
    const brokers = deps.healthProbes?.checkBrokers
      ? await deps.healthProbes.checkBrokers()
      : { kafka: true, rabbitmq: true };

    const providers = deps.providerRegistry?.getStatusSummary() ?? [];
    const circuits = deps.circuitBreakers?.getAllStates() ?? {};
    const healthy = dbOk && redisOk && brokers.kafka && brokers.rabbitmq;

    return reply.status(healthy ? 200 : 503).send({
      status: healthy ? 'ok' : 'degraded',
      service: 'notification-engine',
      dependencies: {
        postgres: dbOk ? 'up' : 'down',
        redis: redisOk ? 'up' : 'down',
        kafka: brokers.kafka ? 'up' : 'down',
        rabbitmq: brokers.rabbitmq ? 'up' : 'down',
      },
      providers,
      circuit_breakers: circuits,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/metrics', async (_request, reply) => {
    const text = await metricsService.getMetricsText();
    return reply.header('Content-Type', metricsService.registry.contentType).send(text);
  });

  app.get('/dashboard', async (_request, reply) => {
    return reply
      .header('Content-Type', 'text/html; charset=utf-8')
      .status(200)
      .send(DASHBOARD_HTML);
  });

  registerEventsRoutes(app, deps.pipeline, deps.authService, deps.rateLimiter);
  registerPreferencesRoutes(app, deps.preferenceService, deps.rateLimiter);
  registerNotificationsRoutes(app, deps.db);

  if (deps.analyticsService) {
    registerAnalyticsRoutes(
      app,
      deps.analyticsService,
      deps.authService,
      deps.rateLimiter,
      deps.deduplicator,
      deps.abTestingService,
      deps.businessImpactService,
      deps.preferenceService,
    );
  }
  if (deps.complianceAuditService) {
    registerComplianceRoutes(app, deps.complianceAuditService, deps.authService, deps.rateLimiter);
  }
  if (deps.retryAndDlq) {
    registerDlqRoutes(app, deps.retryAndDlq, deps.authService, deps.rateLimiter);
  }
  registerWebhooksAndPrivacyRoutes(app, {
    orchestrator: deps.orchestrator,
    privacyService: deps.privacyService,
    analyticsService: deps.analyticsService,
    authService: deps.authService,
    rateLimiter: deps.rateLimiter,
  });

  return app;
}
