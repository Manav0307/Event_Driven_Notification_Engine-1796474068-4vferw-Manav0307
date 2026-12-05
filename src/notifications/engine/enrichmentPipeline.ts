import type { Knex } from 'knex';
import type Redis from 'ioredis';
import { v4 as uuidv4 } from 'uuid';
import type {
  DecryptedUserContext,
  NotificationChannel,
  NotificationStatus,
  UserRecord,
} from '../../database/models/types';
import { getEventDefinition } from '../../events/taxonomy';
import type { ValidatedEventEnvelope } from '../../events/validators/event.validator';
import { EventDeduplicator } from '../../events/deduplication';
import { EventBusPublisher, KAFKA_TOPICS } from '../../events/kafka/kafkaClient';
import { PreferenceService } from '../../preferences/preferenceService';
import { TemplateEngine } from '../../templates/engine/templateEngine';
import { DndComplianceService } from '../../compliance/dnd/dndService';
import { FrequencyCapService } from '../../compliance/frequency-cap/frequencyCapService';
import { NotificationBudgetService } from '../../compliance/frequency-cap/notificationBudget';
import { QuietHoursService } from '../../compliance/quiet-hours/quietHoursService';
import { NotificationStateMachine } from '../state-machine/stateMachine';
import { QueuePublisher } from '../routing/rabbitmqPublisher';
import { BackpressureController, SystemLoadMetrics } from './backpressure';
import { DigestAggregatorService } from './digestAggregator';
import { EventQualificationService } from './qualificationService';
import { decryptPii } from '../../utils/crypto';
import { ConflictError, NotFoundError } from '../../utils/errors';
import { withCorrelation } from '../../utils/logger';

export interface IngestAcceptedResult {
  notification_id: string;
  notification_ids: string[];
  event_id: string;
  correlation_id: string;
  status: NotificationStatus;
  channels_targeted: NotificationChannel[];
  estimated_delivery_ms: number;
  created_at: string;
}

export interface ChannelProcessingOutcome {
  notification_id: string;
  channel: NotificationChannel;
  final_status: NotificationStatus;
  compliance: Record<string, unknown>;
}

function getEstimatedDeliveryMs(channels: NotificationChannel[], priority: number): number {
  if (priority === 1) return 3000;
  if (channels.includes('push') || channels.includes('in_app')) return 1000;
  if (channels.includes('sms')) return 5000;
  return 10000;
}

export class NotificationPipelineEngine {
  private readonly stateMachine: NotificationStateMachine;
  private readonly budgetService: NotificationBudgetService;
  private readonly qualificationService: EventQualificationService;
  private readonly digestAggregator: DigestAggregatorService;

  constructor(
    private readonly db: Knex,
    private readonly redis: Redis | null,
    private readonly deduplicator: EventDeduplicator,
    private readonly preferenceService: PreferenceService,
    private readonly templateEngine: TemplateEngine,
    private readonly dndService: DndComplianceService,
    private readonly frequencyCapService: FrequencyCapService,
    private readonly quietHoursService: QuietHoursService,
    private readonly queuePublisher?: QueuePublisher,
    private readonly kafkaPublisher?: EventBusPublisher,
    options?: {
      budgetService?: NotificationBudgetService;
      backpressureController?: BackpressureController;
      qualificationService?: EventQualificationService;
      digestAggregator?: DigestAggregatorService;
    },
  ) {
    this.stateMachine = new NotificationStateMachine(db);
    this.budgetService = options?.budgetService ?? new NotificationBudgetService(redis);
    this.digestAggregator = options?.digestAggregator ?? new DigestAggregatorService(redis);
    this.qualificationService =
      options?.qualificationService ??
      new EventQualificationService(
        this.dndService,
        this.frequencyCapService,
        this.quietHoursService,
        this.budgetService,
        options?.backpressureController,
      );
  }

  public getQualificationService(): EventQualificationService {
    return this.qualificationService;
  }

  public getDigestAggregator(): DigestAggregatorService {
    return this.digestAggregator;
  }

  public getBudgetService(): NotificationBudgetService {
    return this.budgetService;
  }

  public async resolveUserContext(userIdParam: string): Promise<DecryptedUserContext> {
    const cacheKey = `ctx:user:${userIdParam}`;
    if (this.redis) {
      try {
        const cached = await this.redis.get(cacheKey);
        if (cached) {
          return JSON.parse(cached) as DecryptedUserContext;
        }
      } catch {
        // fallback to DB
      }
    }

    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      userIdParam,
    );
    const query = this.db<UserRecord>('users');
    const row = isUuid
      ? await query.where({ id: userIdParam }).orWhere({ external_user_id: userIdParam }).first()
      : await query.where({ external_user_id: userIdParam }).first();

    if (!row) {
      throw new NotFoundError(`User not found: ${userIdParam}`);
    }

    const ctx: DecryptedUserContext = {
      id: row.id,
      external_user_id: row.external_user_id,
      phone_number: decryptPii(row.phone_encrypted),
      email: decryptPii(row.email_encrypted),
      phone_hash: row.phone_hash,
      email_hash: row.email_hash,
      full_name: row.full_name,
      preferred_language: row.preferred_language,
      timezone: row.timezone,
      segment: row.segment,
      quiet_hours_start: row.quiet_hours_start,
      quiet_hours_end: row.quiet_hours_end,
    };

    if (this.redis) {
      try {
        await this.redis.set(cacheKey, JSON.stringify(ctx), 'EX', 900);
      } catch {
        // non-fatal
      }
    }

    return ctx;
  }

  /**
   * Entry point for POST /api/v1/events:
   * 1. Deduplicates event via Redis idempotency key
   * 2. Resolves targeted channels via 4-layer preferences
   * 3. Persists CREATED notification rows + state logs
   * 4. Emits to Kafka (or processes synchronously if Kafka publisher is omitted)
   */
  public async ingestEvent(
    event: ValidatedEventEnvelope,
    options: { processSynchronously?: boolean } = {},
  ): Promise<IngestAcceptedResult> {
    const correlationId = uuidv4();
    const log = withCorrelation(correlationId);
    const dedupKey = this.deduplicator.buildKey({
      idempotencyKey: event.idempotency_key,
      eventType: event.event_type,
      userId: event.user_id,
      timestampIso: event.timestamp,
    });

    const dedup = await this.deduplicator.checkAndMark(dedupKey, event.event_type);
    if (dedup.isDuplicate) {
      log.info({ event_id: event.event_id, dedupKey }, 'Duplicate event dropped at ingestion');
      throw new ConflictError(`Duplicate event detected for key ${dedupKey}`);
    }

    const def = getEventDefinition(event.event_type);
    const priority = event.priority ?? def.priority;
    const user = await this.resolveUserContext(event.user_id);
    const { channels } = await this.preferenceService.resolveEffectiveChannels(
      user.external_user_id,
      event.event_type,
    );

    const createdAt = new Date();
    const notificationIds: string[] = [];

    for (const channel of channels) {
      const notificationId = uuidv4();
      const templateVersion = 1;
      await this.db('notifications').insert({
        id: notificationId,
        event_type: event.event_type,
        event_id: event.event_id,
        correlation_id: correlationId,
        user_id: user.id,
        channel,
        priority,
        status: 'CREATED',
        template_id: `${event.event_type}-v${templateVersion}`,
        template_version: templateVersion,
        personalisation_data: event.payload,
        max_retries: priority === 1 ? 10 : priority === 2 ? 5 : priority === 3 ? 3 : 2,
        created_at: createdAt,
        updated_at: createdAt,
      });

      await this.stateMachine.recordInitialCreation({
        notificationId,
        createdAt,
        actor: 'event_ingestion',
        metadata: { event_type: event.event_type, channel, correlation_id: correlationId },
      });

      notificationIds.push(notificationId);
    }

    if (this.kafkaPublisher && !options.processSynchronously) {
      const topic = priority === 1 ? KAFKA_TOPICS.CRITICAL : KAFKA_TOPICS.STANDARD;
      await this.kafkaPublisher.publishEvent({
        topic,
        partitionKey: user.id,
        correlationId,
        payload: {
          correlation_id: correlationId,
          created_at: createdAt.toISOString(),
          notification_ids: notificationIds,
          channels,
          event: event as unknown as Record<string, unknown>,
        },
      });
    } else {
      await this.processCreatedNotifications({
        notificationIds,
        createdAt,
        event,
        user,
        channels,
        correlationId,
      });
    }

    return {
      notification_id: `ntf_${notificationIds[0] ?? uuidv4()}`,
      notification_ids: notificationIds,
      event_id: event.event_id,
      correlation_id: correlationId,
      status: 'CREATED',
      channels_targeted: channels,
      estimated_delivery_ms: getEstimatedDeliveryMs(channels, priority),
      created_at: createdAt.toISOString(),
    };
  }

  /**
   * Two-Phase Execution (Slack C6.2):
   * Phase 1 (Qualification): Backpressure -> DND -> Notification Budget -> Frequency Cap -> Quiet Hours
   * Phase 2 (Delivery): Only qualified events render templates -> ENRICHED -> ROUTED -> QUEUED
   */
  public async processCreatedNotifications(params: {
    notificationIds: string[];
    createdAt: Date;
    event: ValidatedEventEnvelope;
    user: DecryptedUserContext;
    channels: NotificationChannel[];
    correlationId: string;
    systemLoadMetrics?: SystemLoadMetrics;
    now?: Date;
  }): Promise<ChannelProcessingOutcome[]> {
    const def = getEventDefinition(params.event.event_type);
    const priority = params.event.priority ?? def.priority;
    const outcomes: ChannelProcessingOutcome[] = [];
    const log = withCorrelation(params.correlationId);

    for (let i = 0; i < params.notificationIds.length; i++) {
      const notificationId = params.notificationIds[i]!;
      const channel = params.channels[i]!;

      // Phase 1: Qualification (before heavy rendering or queue allocation)
      const qualification = await this.qualificationService.qualify({
        notificationId,
        user: params.user,
        eventType: params.event.event_type,
        channel,
        priority,
        systemLoadMetrics: params.systemLoadMetrics,
        now: params.now,
      });

      if (!qualification.qualified) {
        await this.stateMachine.transition({
          notificationId,
          notificationCreatedAt: params.createdAt,
          fromStatus: 'CREATED',
          toStatus: qualification.targetStatus,
          actor: qualification.actor,
          metadata: {
            decision: qualification.decision,
            notified_state: false,
            digest_converted: qualification.digest_converted,
            suppression_reason: qualification.reason ?? qualification.decision,
            ...qualification.complianceMetadata,
          },
          extraUpdates: {
            failed_reason: qualification.reason ?? qualification.decision,
            metadata: {
              notified_state: false,
              decision: qualification.decision,
              digest_converted: qualification.digest_converted,
              suppression_reason: qualification.reason ?? qualification.decision,
              compliance: qualification.complianceMetadata,
            },
          },
        });

        if (qualification.targetStatus === 'CAPPED' || qualification.targetStatus === 'QUIET') {
          await this.digestAggregator.enqueue(params.user.id, {
            notification_id: notificationId,
            event_type: params.event.event_type,
            reason: qualification.reason ?? qualification.decision,
            queued_at: new Date().toISOString(),
          });
        }

        log.info(
          {
            notificationId,
            channel,
            decision: qualification.decision,
            status: qualification.targetStatus,
          },
          'Notification suppressed/deferred during Phase 1 qualification (template rendering skipped)',
        );

        outcomes.push({
          notification_id: notificationId,
          channel,
          final_status: qualification.targetStatus,
          compliance: qualification.complianceMetadata,
        });
        continue;
      }

      // Phase 2: Delivery (Template Render -> ENRICHED -> ROUTED -> QUEUED)
      const rendered = this.templateEngine.renderForChannel({
        eventType: params.event.event_type,
        channel,
        payload: params.event.payload,
        user: params.user,
        eventId: params.event.event_id,
      });

      await this.stateMachine.transition({
        notificationId,
        notificationCreatedAt: params.createdAt,
        fromStatus: 'CREATED',
        toStatus: 'ENRICHED',
        actor: 'enrichment_worker',
        metadata: { locale: rendered.locale, template_id: rendered.template_id },
        extraUpdates: {
          template_id: rendered.template_id,
          template_version: rendered.template_version,
          rendered_content: rendered,
        },
      });

      const complianceMeta = qualification.complianceMetadata;

      await this.stateMachine.transition({
        notificationId,
        notificationCreatedAt: params.createdAt,
        fromStatus: 'ENRICHED',
        toStatus: 'ROUTED',
        actor: 'routing_engine',
        metadata: { channel, notified_state: true, compliance: complianceMeta },
        extraUpdates: {
          metadata: {
            notified_state: true,
            compliance: complianceMeta,
          },
        },
      });

      await this.stateMachine.transition({
        notificationId,
        notificationCreatedAt: params.createdAt,
        fromStatus: 'ROUTED',
        toStatus: 'QUEUED',
        actor: 'rabbitmq_publisher',
        metadata: { queue: `notifications.${channel}` },
      });

      if (this.queuePublisher) {
        await this.queuePublisher.publishToChannelQueue({
          notification_id: notificationId,
          notification_created_at: params.createdAt.toISOString(),
          correlation_id: params.correlationId,
          event_type: params.event.event_type,
          user_id: params.user.id,
          channel,
          priority,
          rendered_content: rendered as unknown as Record<string, unknown>,
        });
      }

      log.info(
        { notificationId, channel, event_type: params.event.event_type },
        'Notification queued',
      );
      outcomes.push({
        notification_id: notificationId,
        channel,
        final_status: 'QUEUED',
        compliance: complianceMeta,
      });
    }

    return outcomes;
  }
}
