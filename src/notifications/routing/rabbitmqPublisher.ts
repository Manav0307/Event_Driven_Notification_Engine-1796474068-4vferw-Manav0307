import amqplib, { Channel } from 'amqplib';
import { getEnv } from '../../config/env';
import type { NotificationChannel } from '../../database/models/types';
import { logger } from '../../utils/logger';

type AmqpConnection = Awaited<ReturnType<typeof amqplib.connect>>;

export interface QueuedDeliveryMessage {
  notification_id: string;
  notification_created_at: string;
  correlation_id: string;
  event_type: string;
  user_id: string;
  channel: NotificationChannel;
  priority: number;
  rendered_content: Record<string, unknown>;
}

export interface QueuePublisher {
  publishToChannelQueue(msg: QueuedDeliveryMessage): Promise<void>;
}

export function mapPriorityToRabbitMq(priority: number): number {
  if (priority <= 1) return 10;
  if (priority === 2) return 7;
  if (priority === 3) return 4;
  return 1;
}

const CHANNELS: NotificationChannel[] = [
  'sms',
  'email',
  'push',
  'whatsapp',
  'in_app',
  'ivr_call',
  'webhook',
];

export class RabbitMqPublisher implements QueuePublisher {
  private connection: AmqpConnection | null = null;
  private channel: Channel | null = null;

  public async connect(): Promise<void> {
    if (this.channel) {
      return;
    }
    const env = getEnv();
    this.connection = await amqplib.connect(env.RABBITMQ_URL);
    const confirmChannel = await this.connection.createConfirmChannel();
    this.channel = confirmChannel;

    await confirmChannel.assertExchange('dlx.notifications', 'direct', { durable: true });
    await confirmChannel.assertQueue('notifications.dlq', { durable: true });
    await confirmChannel.bindQueue('notifications.dlq', 'dlx.notifications', 'dlq');

    for (const ch of CHANNELS) {
      await confirmChannel.assertQueue(`notifications.${ch}`, {
        durable: true,
        arguments: {
          'x-max-priority': 10,
          'x-dead-letter-exchange': 'dlx.notifications',
          'x-dead-letter-routing-key': 'dlq',
        },
      });
    }
    logger.info('RabbitMQ priority queues and DLX configured');
  }

  public async publishToChannelQueue(msg: QueuedDeliveryMessage): Promise<void> {
    if (!this.channel) {
      await this.connect();
    }
    const queueName = `notifications.${msg.channel}`;
    const body = Buffer.from(JSON.stringify(msg));
    this.channel!.sendToQueue(queueName, body, {
      persistent: true,
      priority: mapPriorityToRabbitMq(msg.priority),
      correlationId: msg.correlation_id,
      messageId: msg.notification_id,
      contentType: 'application/json',
    });
  }

  public async close(): Promise<void> {
    if (this.channel) {
      await this.channel.close();
      this.channel = null;
    }
    if (this.connection) {
      await this.connection.close();
      this.connection = null;
    }
  }
}
