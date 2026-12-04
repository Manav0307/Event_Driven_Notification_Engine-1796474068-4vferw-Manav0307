import { getEnv } from './config/env';
import type { NotificationChannel } from './database/models/types';
import { closeDb, getDb } from './database/client';
import { closeRedis, getRedis } from './database/redis';
import { EventDeduplicator } from './events/deduplication';
import { KafkaEventBus, KAFKA_TOPICS, KafkaEventEnvelope } from './events/kafka/kafkaClient';
import { validateIngestEvent } from './events/validators/event.validator';
import { TemplateEngine } from './templates/engine/templateEngine';
import { PreferenceService } from './preferences/preferenceService';
import { DndComplianceService } from './compliance/dnd/dndService';
import { FrequencyCapService } from './compliance/frequency-cap/frequencyCapService';
import { QuietHoursService } from './compliance/quiet-hours/quietHoursService';
import { RabbitMqPublisher } from './notifications/routing/rabbitmqPublisher';
import { NotificationPipelineEngine } from './notifications/engine/enrichmentPipeline';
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
  const quietHoursService = new QuietHoursService(redis);
  const rabbitPublisher = new RabbitMqPublisher();
  const kafkaBus = new KafkaEventBus();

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

  const app = await buildApp({ db, pipeline, preferenceService });
  await app.listen({ port: env.PORT, host: '0.0.0.0' });
  logger.info({ port: env.PORT }, 'Notification Engine Phase 1 started');

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, 'Graceful shutdown initiated');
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
