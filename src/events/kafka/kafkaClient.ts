import { Consumer, EachMessagePayload, Kafka, logLevel, Producer } from 'kafkajs';
import { getEnv } from '../../config/env';
import { TransientError } from '../../utils/errors';
import { logger } from '../../utils/logger';

export const KAFKA_TOPICS = {
  CRITICAL: 'notification-critical',
  STANDARD: 'notification-events',
  DLQ: 'notification-dlq',
} as const;

export interface KafkaEventEnvelope {
  correlation_id: string;
  created_at: string;
  notification_ids: string[];
  channels: string[];
  event: Record<string, unknown>;
}

export interface EventBusPublisher {
  publishEvent(params: {
    topic: string;
    partitionKey: string;
    correlationId: string;
    payload: KafkaEventEnvelope;
  }): Promise<void>;
}

export class KafkaEventBus implements EventBusPublisher {
  private readonly kafka: Kafka;
  private producer: Producer | null = null;
  private readonly consumers: Consumer[] = [];

  constructor() {
    const env = getEnv();
    this.kafka = new Kafka({
      clientId: env.KAFKA_CLIENT_ID,
      brokers: env.KAFKA_BROKERS.split(',').map((b) => b.trim()),
      logLevel: logLevel.WARN,
    });
  }

  public async connectProducer(): Promise<void> {
    if (this.producer) {
      return;
    }
    this.producer = this.kafka.producer({
      idempotent: true,
      maxInFlightRequests: 5,
      retry: { retries: 5 },
    });
    await this.producer.connect();
    logger.info('Kafka idempotent producer connected');
  }

  public async ensureTopics(): Promise<void> {
    const admin = this.kafka.admin();
    await admin.connect();
    try {
      await admin.createTopics({
        waitForLeaders: true,
        topics: [
          { topic: KAFKA_TOPICS.CRITICAL, numPartitions: 6, replicationFactor: 1 },
          { topic: KAFKA_TOPICS.STANDARD, numPartitions: 6, replicationFactor: 1 },
          { topic: KAFKA_TOPICS.DLQ, numPartitions: 3, replicationFactor: 1 },
        ],
      });
    } finally {
      await admin.disconnect();
    }
  }

  public async publishEvent(params: {
    topic: string;
    partitionKey: string;
    correlationId: string;
    payload: KafkaEventEnvelope;
  }): Promise<void> {
    if (!this.producer) {
      await this.connectProducer();
    }
    try {
      await this.producer!.send({
        topic: params.topic,
        acks: -1,
        messages: [
          {
            key: params.partitionKey,
            value: JSON.stringify(params.payload),
            headers: {
              'x-correlation-id': params.correlationId,
            },
          },
        ],
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(
        { err: msg, topic: params.topic },
        'Kafka publish failed; wrapping as TransientError',
      );
      throw new TransientError(`Kafka broker publish failed: ${msg}`, 'KAFKA_UNAVAILABLE');
    }
  }

  public async startConsumer(params: {
    groupId: string;
    topic: string;
    onMessage: (payload: EachMessagePayload) => Promise<void>;
  }): Promise<Consumer> {
    const env = getEnv();
    const consumer = this.kafka.consumer({
      groupId: params.groupId,
      sessionTimeout: env.KAFKA_SESSION_TIMEOUT_MS,
      heartbeatInterval: env.KAFKA_HEARTBEAT_INTERVAL_MS,
      rebalanceTimeout: env.KAFKA_MAX_POLL_INTERVAL_MS,
    });
    await consumer.connect();
    await consumer.subscribe({ topic: params.topic, fromBeginning: false });

    await consumer.run({
      autoCommit: false,
      eachMessage: async (msgPayload) => {
        await params.onMessage(msgPayload);
        const nextOffset = (BigInt(msgPayload.message.offset) + 1n).toString();
        await consumer.commitOffsets([
          {
            topic: msgPayload.topic,
            partition: msgPayload.partition,
            offset: nextOffset,
          },
        ]);
      },
    });

    this.consumers.push(consumer);
    return consumer;
  }

  public async disconnect(): Promise<void> {
    for (const c of this.consumers) {
      await c.disconnect();
    }
    if (this.producer) {
      await this.producer.disconnect();
      this.producer = null;
    }
  }
}
