import type { Knex } from 'knex';
import type Redis from 'ioredis';
import type {
  DecryptedUserContext,
  NotificationChannel,
  NotificationRecord,
} from '../database/models/types';
import { DndComplianceService } from '../compliance/dnd/dndService';
import { EventCode } from '../events/taxonomy';
import { NotificationStateMachine } from '../notifications/state-machine/stateMachine';
import { BackpressureController } from '../notifications/engine/backpressure';
import { metricsService } from '../observability/metrics';
import { withCorrelation } from '../utils/logger';
import { CircuitBreakerManager, circuitStateToNumeric } from './circuit-breaker/circuitBreaker';
import { ProviderRegistry } from './providers/providerRegistry';
import type { DeliveryResult, PreparedNotification } from './providers/types';
import { RetryAndDlqService } from './retry/retryService';

export interface DeliverResultSummary {
  notificationId: string;
  channel: NotificationChannel;
  provider?: string;
  status: 'SENT' | 'DELIVERED' | 'RETRYING' | 'DLQ' | 'DND' | 'SKIPPED_DUPLICATE';
  externalId?: string;
  failoverUsed: boolean;
  fallbackChannel?: NotificationChannel;
}

export interface SagaStepOutcome {
  channel: NotificationChannel;
  result: DeliverResultSummary;
}

export class DeliveryOrchestrator {
  private readonly stateMachine: NotificationStateMachine;

  constructor(
    private readonly db: Knex,
    private readonly redis: Redis | null,
    private readonly providerRegistry: ProviderRegistry,
    private readonly circuitBreakers: CircuitBreakerManager,
    private readonly dndService: DndComplianceService,
    private readonly retryService: RetryAndDlqService,
    private readonly onAlert?: (alertName: string, payload: Record<string, unknown>) => void,
    private readonly backpressure?: BackpressureController,
  ) {
    this.stateMachine = new NotificationStateMachine(db);
  }

  private resolveRecipientAddress(
    channel: NotificationChannel,
    user: DecryptedUserContext,
    metadata?: Record<string, unknown> | null,
  ): string {
    if (channel === 'sms' || channel === 'whatsapp' || channel === 'ivr_call') {
      return user.phone_number;
    }
    if (channel === 'email') {
      return user.email;
    }
    if (channel === 'push') {
      return (metadata?.device_token as string) || `fcm_token_${user.external_user_id}`;
    }
    if (channel === 'webhook') {
      return (metadata?.webhook_url as string) || 'https://example.invalid/webhook';
    }
    return user.external_user_id;
  }

  private async acquireDispatchLock(notificationId: string): Promise<boolean> {
    if (!this.redis) return true;
    try {
      const ok = await this.redis.set(`dispatch:idemp:${notificationId}`, '1', 'EX', 86400, 'NX');
      return ok === 'OK';
    } catch {
      return true;
    }
  }

  /**
   * Executes delivery across ordered providers for a channel with:
   * - Idempotency guard (prevents duplicate sends during failover/recovery)
   * - Final pre-dispatch TRAI DND check for SMS/IVR (Lesson C3)
   * - Circuit Breaker check & automatic primary -> secondary failover
   * - Exponential backoff retry / DLQ on failure
   */
  public async deliverNotification(
    notification: NotificationRecord,
    user: DecryptedUserContext,
  ): Promise<DeliverResultSummary> {
    const log = withCorrelation(notification.correlation_id);

    // Prevent double-send if primary recovers mid-failover or redelivery occurs
    if (notification.status === 'SENT' || notification.status === 'DELIVERED') {
      return {
        notificationId: notification.id,
        channel: notification.channel,
        provider: notification.provider ?? undefined,
        status: 'SKIPPED_DUPLICATE',
        failoverUsed: false,
      };
    }

    const locked = await this.acquireDispatchLock(notification.id);
    if (!locked) {
      return {
        notificationId: notification.id,
        channel: notification.channel,
        status: 'SKIPPED_DUPLICATE',
        failoverUsed: false,
      };
    }

    // Final-moment TRAI DND check right before SMS/IVR dispatch
    if (notification.channel === 'sms' || notification.channel === 'ivr_call') {
      const finalDnd = await this.dndService.evaluate({
        userId: user.id,
        phoneHash: user.phone_hash,
        eventType: notification.event_type as EventCode,
        channel: notification.channel,
      });
      if (!finalDnd.allowed) {
        await this.stateMachine.transition({
          notificationId: notification.id,
          notificationCreatedAt: new Date(notification.created_at),
          fromStatus: notification.status,
          toStatus: 'DND',
          actor: 'pre_dispatch_dnd_guard',
          metadata: { ...finalDnd },
          extraUpdates: { failed_reason: finalDnd.reason ?? finalDnd.dnd_result },
        });
        metricsService.dndBlocksTotal.inc({ classification: finalDnd.classification });
        this.onAlert?.('DNDViolationDetected', {
          notificationId: notification.id,
          eventType: notification.event_type,
        });
        return {
          notificationId: notification.id,
          channel: notification.channel,
          status: 'DND',
          failoverUsed: false,
        };
      }
    }

    const providers = this.providerRegistry.getProvidersForChannel(notification.channel);
    if (providers.length === 0) {
      const outcome = await this.retryService.handleFailure({
        notification,
        provider: 'none',
        reason: `No active providers available for channel ${notification.channel}`,
        failureType: 'CONFIGURATION_ERROR',
        actor: 'delivery_worker',
      });
      return {
        notificationId: notification.id,
        channel: notification.channel,
        status: outcome.action,
        failoverUsed: false,
      };
    }

    const rendered = (notification.rendered_content ?? {}) as Record<string, unknown>;
    const prepared: PreparedNotification = {
      notificationId: notification.id,
      correlationId: notification.correlation_id,
      eventType: notification.event_type,
      userId: user.external_user_id,
      recipient: this.resolveRecipientAddress(notification.channel, user, notification.metadata),
      channel: notification.channel,
      priority: notification.priority,
      subject: rendered.subject as string | undefined,
      body: (rendered.body as string) || `${notification.event_type} alert`,
      html: rendered.html as string | undefined,
      title: rendered.title as string | undefined,
      data: rendered.data as Record<string, unknown> | undefined,
      whatsappTemplate: rendered.whatsapp_template as string | undefined,
      whatsappParameters: rendered.whatsapp_parameters as string[] | undefined,
    };

    this.retryService.recordPrimarySend();

    let lastError = 'All providers unavailable';
    let lastFailureType: 'TRANSIENT' | 'PERMANENT' | 'CONFIGURATION_ERROR' = 'TRANSIENT';
    let failoverUsed = false;

    for (let idx = 0; idx < providers.length; idx++) {
      const provider = providers[idx]!;
      const breaker = this.circuitBreakers.getBreaker(provider.name);

      if (!breaker.canExecute()) {
        failoverUsed = true;
        metricsService.providerCircuitState.set(
          { provider: provider.name },
          circuitStateToNumeric(breaker.getState()),
        );
        continue;
      }

      if (idx > 0) {
        failoverUsed = true;
      }

      try {
        const result: DeliveryResult = await provider.send(prepared);
        if (result.success) {
          breaker.recordSuccess();
          metricsService.providerCircuitState.set({ provider: provider.name }, 0);

          const targetState = result.status === 'DELIVERED' ? 'DELIVERED' : 'SENT';
          await this.stateMachine.transition({
            notificationId: notification.id,
            notificationCreatedAt: new Date(notification.created_at),
            fromStatus: notification.status,
            toStatus: 'SENT',
            actor: `${notification.channel}_delivery_worker`,
            metadata: {
              provider: provider.name,
              external_id: result.externalId,
              failover_used: failoverUsed,
            },
            extraUpdates: {
              provider: provider.name,
              external_id: result.externalId ?? null,
              cost_paisa: result.costPaisa,
              delivery_attempts: notification.delivery_attempts + 1,
            },
          });

          if (targetState === 'DELIVERED') {
            const deliveredAt = new Date();
            await this.stateMachine.transition({
              notificationId: notification.id,
              notificationCreatedAt: new Date(notification.created_at),
              fromStatus: 'SENT',
              toStatus: 'DELIVERED',
              actor: `${notification.channel}_delivery_worker`,
              metadata: { provider: provider.name, external_id: result.externalId },
              extraUpdates: { delivered_at: deliveredAt },
            });
          }

          metricsService.deliveryTotal.inc({
            channel: notification.channel,
            provider: provider.name,
            status: targetState,
          });
          metricsService.deliveryLatencySeconds.observe(
            { channel: notification.channel, priority: String(notification.priority) },
            (Date.now() - new Date(notification.created_at).getTime()) / 1000,
          );

          return {
            notificationId: notification.id,
            channel: notification.channel,
            provider: provider.name,
            status: targetState,
            externalId: result.externalId,
            failoverUsed,
          };
        }

        lastError = result.errorMessage ?? result.errorCode ?? 'Provider send failed';
        lastFailureType = result.failureType ?? 'PERMANENT';
        if (lastFailureType === 'TRANSIENT') {
          // Do not trip circuit breaker on client-side WhatsApp tier throttling
          if (
            !(
              notification.channel === 'whatsapp' &&
              (result.errorCode === 'RATE_LIMIT_80_PER_SEC' ||
                result.errorCode === 'DAILY_TIER_LIMIT_EXCEEDED' ||
                result.errorCode === 'TEMPLATE_QUALITY_RED')
            )
          ) {
            breaker.recordFailure(lastError);
            metricsService.providerCircuitState.set(
              { provider: provider.name },
              circuitStateToNumeric(breaker.getState()),
            );
          }
        } else {
          // Permanent recipient error shouldn't open circuit or retry endlessly
          break;
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        lastFailureType = 'TRANSIENT';
        breaker.recordFailure(lastError);
        const numericState = circuitStateToNumeric(breaker.getState());
        metricsService.providerCircuitState.set({ provider: provider.name }, numericState);
        if (numericState === 2) {
          this.onAlert?.('ProviderCircuitOpen', { provider: provider.name, reason: lastError });
        }
        log.warn(
          { provider: provider.name, err: lastError },
          'Provider send threw transient error; attempting failover',
        );
      }
    }

    // Non-critical SMS outage fallback -> reroute to WhatsApp if all SMS providers failed/OPEN (Section B2.2)
    if (
      notification.channel === 'sms' &&
      notification.priority > 1 &&
      lastFailureType === 'TRANSIENT'
    ) {
      const whatsappProviders = this.providerRegistry.getProvidersForChannel('whatsapp');
      for (const waProvider of whatsappProviders) {
        const waBreaker = this.circuitBreakers.getBreaker(waProvider.name);
        if (!waBreaker.canExecute()) continue;
        try {
          const waResult = await waProvider.send({
            ...prepared,
            channel: 'whatsapp',
          });
          if (waResult.success) {
            waBreaker.recordSuccess();
            await this.stateMachine.transition({
              notificationId: notification.id,
              notificationCreatedAt: new Date(notification.created_at),
              fromStatus: notification.status,
              toStatus: 'SENT',
              actor: 'sms_to_whatsapp_fallback',
              metadata: {
                original_channel: 'sms',
                fallback_channel: 'whatsapp',
                provider: waProvider.name,
                external_id: waResult.externalId,
              },
              extraUpdates: {
                provider: waProvider.name,
                external_id: waResult.externalId ?? null,
                cost_paisa: waResult.costPaisa,
                delivery_attempts: notification.delivery_attempts + 1,
              },
            });
            return {
              notificationId: notification.id,
              channel: notification.channel,
              provider: waProvider.name,
              status: 'SENT',
              externalId: waResult.externalId,
              failoverUsed: true,
              fallbackChannel: 'whatsapp',
            };
          }
        } catch {
          waBreaker.recordFailure('WhatsApp fallback failed');
        }
      }
    }

    // WhatsApp throttled / quality-RED fallback -> reroute to SMS or Push (Section C2.3)
    if (notification.channel === 'whatsapp' && lastFailureType === 'TRANSIENT') {
      const fallbackOrder: NotificationChannel[] = ['push', 'sms'];
      for (const fbChannel of fallbackOrder) {
        const fbProviders = this.providerRegistry.getProvidersForChannel(fbChannel);
        for (const fbProvider of fbProviders) {
          const fbBreaker = this.circuitBreakers.getBreaker(fbProvider.name);
          if (!fbBreaker.canExecute()) continue;
          try {
            const fbResult = await fbProvider.send({
              ...prepared,
              channel: fbChannel,
              recipient: this.resolveRecipientAddress(fbChannel, user, notification.metadata),
            });
            if (fbResult.success) {
              fbBreaker.recordSuccess();
              await this.stateMachine.transition({
                notificationId: notification.id,
                notificationCreatedAt: new Date(notification.created_at),
                fromStatus: notification.status,
                toStatus: 'SENT',
                actor: 'whatsapp_throttle_fallback',
                metadata: {
                  original_channel: 'whatsapp',
                  fallback_channel: fbChannel,
                  provider: fbProvider.name,
                  external_id: fbResult.externalId,
                },
                extraUpdates: {
                  provider: fbProvider.name,
                  external_id: fbResult.externalId ?? null,
                  cost_paisa: fbResult.costPaisa,
                  delivery_attempts: notification.delivery_attempts + 1,
                },
              });
              return {
                notificationId: notification.id,
                channel: notification.channel,
                provider: fbProvider.name,
                status: 'SENT',
                externalId: fbResult.externalId,
                failoverUsed: true,
                fallbackChannel: fbChannel,
              };
            }
          } catch {
            fbBreaker.recordFailure(`${fbChannel} fallback failed`);
          }
        }
      }
    }

    // Release idempotency lock so scheduled retries can re-attempt cleanly
    if (this.redis) {
      await this.redis.del(`dispatch:idemp:${notification.id}`).catch(() => undefined);
    }

    const failureOutcome = await this.retryService.handleFailure({
      notification,
      provider: providers[0]!.name,
      reason: lastError,
      failureType: lastFailureType,
      actor: `${notification.channel}_delivery_worker`,
    });

    metricsService.deliveryTotal.inc({
      channel: notification.channel,
      provider: providers[0]!.name,
      status: failureOutcome.action,
    });

    return {
      notificationId: notification.id,
      channel: notification.channel,
      provider: providers[0]!.name,
      status: failureOutcome.action,
      failoverUsed,
    };
  }

  /**
   * Saga Pattern for critical multi-channel escalation (Section A1.2C):
   * Attempts channels sequentially or with fallback until one succeeds or escalates to IVR/manual queue.
   */
  public async executeCriticalSaga(
    notificationsByChannel: NotificationRecord[],
    user: DecryptedUserContext,
  ): Promise<SagaStepOutcome[]> {
    const order: NotificationChannel[] = ['push', 'sms', 'whatsapp', 'ivr_call'];
    const ordered = [...notificationsByChannel].sort(
      (a, b) => order.indexOf(a.channel) - order.indexOf(b.channel),
    );
    const outcomes: SagaStepOutcome[] = [];
    let anySucceeded = false;

    for (const item of ordered) {
      const res = await this.deliverNotification(item, user);
      outcomes.push({ channel: item.channel, result: res });
      if (res.status === 'DELIVERED' || res.status === 'SENT') {
        anySucceeded = true;
        // Primary critical delivery confirmed; short-circuit costly fallback (e.g. IVR)
        if (item.channel === 'sms' || item.channel === 'push') {
          break;
        }
      }
    }

    if (!anySucceeded && ordered.length > 0 && this.backpressure) {
      const first = ordered[0]!;
      await this.backpressure.enqueueManualCallEscalation({
        notification_id: first.id,
        event_type: first.event_type,
        user_id: user.external_user_id,
        phone_number: user.phone_number,
        reason: 'All automated Saga channels failed for CRITICAL alert',
        created_at: new Date().toISOString(),
      });
    }
    return outcomes;
  }

  /**
   * Processes provider DLR / webhook callback updates (DELIVERED, READ, BOUNCED, FAILED).
   */
  public async handleDeliveryReceipt(params: {
    externalId: string;
    status: 'DELIVERED' | 'READ' | 'BOUNCED' | 'FAILED';
    provider: string;
    rawMetadata?: Record<string, unknown>;
  }): Promise<{ updated: boolean; notification_id?: string }> {
    const notification = await this.db<NotificationRecord>('notifications')
      .where({ external_id: params.externalId })
      .first();
    if (!notification) {
      return { updated: false };
    }

    if (notification.status === params.status) {
      return { updated: true, notification_id: notification.id };
    }

    const extraUpdates: Record<string, unknown> = {};
    if (params.status === 'DELIVERED') {
      extraUpdates.delivered_at = new Date();
    } else if (params.status === 'READ') {
      extraUpdates.read_at = new Date();
    } else if (params.status === 'BOUNCED' || params.status === 'FAILED') {
      extraUpdates.failed_reason =
        (params.rawMetadata?.reason as string) || `DLR reported ${params.status}`;
    }

    await this.stateMachine.transition({
      notificationId: notification.id,
      notificationCreatedAt: new Date(notification.created_at),
      fromStatus: notification.status,
      toStatus: params.status,
      actor: 'dlr_webhook_handler',
      metadata: {
        provider: params.provider,
        ...(params.rawMetadata ?? {}),
      },
      extraUpdates,
    });

    metricsService.deliveryTotal.inc({
      channel: notification.channel,
      provider: params.provider,
      status: params.status,
    });

    return { updated: true, notification_id: notification.id };
  }
}
