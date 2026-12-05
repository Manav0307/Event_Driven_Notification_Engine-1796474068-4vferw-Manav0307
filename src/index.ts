import { Server as SocketIOServer } from 'socket.io';
import { getEnv } from './config/env';
import { closeDb, getDb } from './database/client';
import { closeRedis, getRedis } from './database/redis';
import type { NotificationChannel, NotificationRecord } from './database/models/types';
import { EventDeduplicator } from './events/deduplication';
import { KafkaEventBus, KAFKA_TOPICS, KafkaEventEnvelope } from './events/kafka/kafkaClient';
import { validateIngestEvent } from './events/validators/event.validator';
import { TemplateEngine } from './templates/engine/templateEngine';
import { PreferenceService } from './preferences/preferenceService';
import { ComplianceAuditService } from './compliance/auditService';
import { DndComplianceService } from './compliance/dnd/dndService';
import { FrequencyCapService } from './compliance/frequency-cap/frequencyCapService';
import { NotificationBudgetService } from './compliance/frequency-cap/notificationBudget';
import { QuietHoursService } from './compliance/quiet-hours/quietHoursService';
import { PrivacyAndRetentionService } from './compliance/privacyService';
import { RabbitMqPublisher } from './notifications/routing/rabbitmqPublisher';
import { BackpressureController } from './notifications/engine/backpressure';
import { NotificationPipelineEngine } from './notifications/engine/enrichmentPipeline';
import { EventQualificationService } from './notifications/engine/qualificationService';
import { ProviderRegistry } from './delivery/providers/providerRegistry';
import { WhatsAppTierManager } from './delivery/providers/whatsappTierManager';
import {
  CircuitBreakerManager,
  circuitStateToNumeric,
} from './delivery/circuit-breaker/circuitBreaker';
import { RetryAndDlqService } from './delivery/retry/retryService';
import { DeliveryOrchestrator } from './delivery/deliveryOrchestrator';
import { AbTestingService } from './analytics/abTestingService';
import { AnalyticsService } from './analytics/analyticsService';
import { BusinessImpactService } from './analytics/businessImpactService';
import { AlertingService } from './observability/alerting';
import { metricsService } from './observability/metrics';
import { startLiveMetricsStream } from './observability/metricsStream';
import { AuthService } from './api/middleware/authMiddleware';
import { SlidingWindowRateLimiter } from './api/middleware/rateLimiter';
import { buildApp } from './api/app';
import { logger } from './utils/logger';

async function bootstrap(): Promise<void> {
  const env = getEnv();
  const db = getDb();
  const redis = getRedis();

  const deduplicator = new EventDeduplicator(redis);
  const preferenceService = new PreferenceService(db, redis);
  const templateEngine = new TemplateEngine();
  const dndService = new DndComplianceService(db, redis);
  const frequencyCapService = new FrequencyCapService(redis);
  const notificationBudgetService = new NotificationBudgetService(redis);
  const quietHoursService = new QuietHoursService(redis);
  const privacyService = new PrivacyAndRetentionService(db, redis);
  const alerting = new AlertingService();
  const complianceAuditService = new ComplianceAuditService(db, alerting);
  const rabbitPublisher = new RabbitMqPublisher();
  const kafkaBus = new KafkaEventBus();

  const whatsAppTierManager = new WhatsAppTierManager(redis);
  const backpressure = new BackpressureController(redis);
  const qualificationService = new EventQualificationService(
    dndService,
    frequencyCapService,
    quietHoursService,
    notificationBudgetService,
    backpressure,
  );
  const providerRegistry = new ProviderRegistry(undefined, whatsAppTierManager);
  const circuitBreakers = new CircuitBreakerManager({}, (event) => {
    metricsService.providerCircuitState.set(
      { provider: event.provider },
      circuitStateToNumeric(event.to),
    );
    if (event.to === 'OPEN') {
      void alerting.triggerAlert('ProviderCircuitOpen', 'HIGH', 'Circuit breaker opened', {
        provider: event.provider,
        reason: event.reason,
      });
    }
  });
  const retryAndDlq = new RetryAndDlqService(db, redis);
  const orchestrator = new DeliveryOrchestrator(
    db,
    redis,
    providerRegistry,
    circuitBreakers,
    dndService,
    retryAndDlq,
    (alertName, payload) => {
      void alerting.triggerAlert(
        alertName,
        alertName === 'DNDViolationDetected' ? 'CRITICAL' : 'HIGH',
        alertName,
        payload,
      );
    },
    backpressure,
  );
  const analyticsService = new AnalyticsService(db, redis);
  const abTestingService = new AbTestingService(db);
  const businessImpactService = new BusinessImpactService(db, analyticsService, dndService);
  const authService = new AuthService(redis);
  const rateLimiter = new SlidingWindowRateLimiter(redis);

  const pipeline = new NotificationPipelineEngine(
    db,
    redis,
    deduplicator,
    preferenceService,
    templateEngine,
    dndService,
    frequencyCapService,
    quietHoursService,
    rabbitPublisher,
    kafkaBus,
    {
      budgetService: notificationBudgetService,
      backpressureController: backpressure,
      qualificationService,
    },
  );

  await rabbitPublisher.connect();
  await kafkaBus.ensureTopics();
  await kafkaBus.connectProducer();

  const handleKafkaMessage = async (rawValue: Buffer | null): Promise<void> => {
    if (!rawValue) return;
    const envelope = JSON.parse(rawValue.toString('utf8')) as KafkaEventEnvelope;
    const validated = validateIngestEvent(envelope.event);
    const user = await pipeline.resolveUserContext(validated.user_id);
    const channels = envelope.channels as NotificationChannel[];
    await pipeline.processCreatedNotifications({
      notificationIds: envelope.notification_ids,
      createdAt: new Date(envelope.created_at),
      event: validated,
      user,
      channels,
      correlationId: envelope.correlation_id,
    });
  };

  await kafkaBus.startConsumer({
    groupId: env.KAFKA_GROUP_CRITICAL,
    topic: KAFKA_TOPICS.CRITICAL,
    onMessage: async ({ message }) => handleKafkaMessage(message.value),
  });

  await kafkaBus.startConsumer({
    groupId: env.KAFKA_GROUP_STANDARD,
    topic: KAFKA_TOPICS.STANDARD,
    onMessage: async ({ message }) => handleKafkaMessage(message.value),
  });

  let shuttingDown = false;
  let inFlightRetries = 0;

  // Poll Redis retry schedule every 2 seconds for due retries
  const retryInterval = setInterval(() => {
    if (shuttingDown) return;
    void (async () => {
      inFlightRetries++;
      const due = await retryAndDlq.popDueRetries(25);
      for (const item of due) {
        if (shuttingDown) break;
        const record = await db<NotificationRecord>('notifications')
          .where({ id: item.notification_id, created_at: new Date(item.created_at) })
          .first();
        if (record && record.status === 'RETRYING') {
          const user = await pipeline.resolveUserContext(record.user_id);
          await orchestrator.deliverNotification(record, user);
        }
      }
    })()
      .catch((err) => logger.warn({ err }, 'Retry scheduler tick failed'))
      .finally(() => {
        inFlightRetries = Math.max(0, inFlightRetries - 1);
      });
  }, 2000);

  const app = await buildApp({
    db,
    redis,
    pipeline,
    preferenceService,
    analyticsService,
    abTestingService,
    businessImpactService,
    complianceAuditService,
    deduplicator,
    retryAndDlq,
    orchestrator,
    privacyService,
    providerRegistry,
    circuitBreakers,
    authService,
    rateLimiter,
    isShuttingDown: () => shuttingDown,
    healthProbes: {
      checkDatabase: async () => {
        try {
          await db.raw('SELECT 1');
          return true;
        } catch {
          return false;
        }
      },
      checkRedis: async () => {
        try {
          return (await redis.ping()) === 'PONG';
        } catch {
          return false;
        }
      },
    },
  });

  const io = new SocketIOServer(app.server, {
    cors: { origin: '*' },
  });
  io.on('connection', (socket) => {
    const userId = socket.handshake.auth?.userId as string | undefined;
    if (userId) {
      void socket.join(`user:${userId}`);
    }
  });
  providerRegistry.inAppProvider.attachSocketServer(io);
  const metricsStreamTimer = startLiveMetricsStream(io, {
    analyticsService,
    circuitBreakers,
    deduplicator,
    alerting,
  });

  await app.listen({ port: env.PORT, host: '0.0.0.0' });
  logger.info(
    { port: env.PORT, providers: providerRegistry.getStatusSummary() },
    'Zetheta Wealth Notification Engine started',
  );

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, 'Graceful shutdown initiated — draining queues and connections');
    shuttingDown = true;
    clearInterval(retryInterval);
    clearInterval(metricsStreamTimer);
    const drainDeadline = Date.now() + 5000;
    while (inFlightRetries > 0 && Date.now() < drainDeadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    io.close();
    await app.close();
    await kafkaBus.disconnect();
    await rabbitPublisher.close();
    await closeRedis();
    await closeDb();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  logger.error({ err }, 'Fatal startup failure');
  process.exit(1);
});
