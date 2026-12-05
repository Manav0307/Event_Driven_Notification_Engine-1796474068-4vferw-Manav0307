import type { Knex } from 'knex';
import { DndComplianceService } from '../../src/compliance/dnd/dndService';
import type { DecryptedUserContext, NotificationRecord } from '../../src/database/models/types';
import { CircuitBreakerManager } from '../../src/delivery/circuit-breaker/circuitBreaker';
import { DeliveryOrchestrator } from '../../src/delivery/deliveryOrchestrator';
import { ProviderRegistry } from '../../src/delivery/providers/providerRegistry';
import type { DeliveryProvider } from '../../src/delivery/providers/types';
import { WhatsAppCloudProvider } from '../../src/delivery/providers/whatsappProvider';
import { WhatsAppTierManager } from '../../src/delivery/providers/whatsappTierManager';
import { RetryAndDlqService } from '../../src/delivery/retry/retryService';
import { BackpressureController } from '../../src/notifications/engine/backpressure';
import { hashPiiForLookup } from '../../src/utils/crypto';
import { TransientError } from '../../src/utils/errors';

function createMinimalMockDb(notifications: Array<Record<string, unknown>>) {
  const db = ((table: string) => {
    if (table === 'notifications') {
      return {
        where: (cond: Record<string, unknown>) => ({
          update: async (updates: Record<string, unknown>) => {
            const match = notifications.find((n) => n.id === cond.id);
            if (!match) return 0;
            Object.assign(match, updates);
            return 1;
          },
        }),
      };
    }
    return {
      insert: async () => [1],
    };
  }) as unknown as Knex;
  (
    db as unknown as { transaction: (fn: (trx: Knex) => Promise<void>) => Promise<void> }
  ).transaction = async (fn) => fn(db);
  return db;
}

describe('Part C Phase 1 Integration: WhatsApp Throttle Fallback & Margin Call Human Escalation', () => {
  const user: DecryptedUserContext = {
    id: '55555555-5555-4555-8555-555555555555',
    external_user_id: 'usr_partc_01',
    phone_number: '+919876543210',
    email: 'partc@zethetawealth.test',
    phone_hash: hashPiiForLookup('+919876543210'),
    email_hash: hashPiiForLookup('partc@zethetawealth.test'),
    full_name: 'Part C Trader',
    preferred_language: 'en',
    timezone: 'Asia/Kolkata',
    segment: 'premium',
    quiet_hours_start: '21:00',
    quiet_hours_end: '08:00',
  };

  it('reroutes throttled WhatsApp notification to Push without tripping circuit breaker', async () => {
    const tierMgr = new WhatsAppTierManager(null, 0); // Daily warmup limit = 0 -> triggers DAILY_TIER_LIMIT_EXCEEDED
    const waProvider = new WhatsAppCloudProvider(tierMgr);
    const pushProvider: DeliveryProvider = {
      name: 'fcm',
      channel: 'push',
      priorityOrder: 1,
      defaultCostPaisa: 0,
      getEffectiveMode: () => 'mock',
      validateRecipient: async () => ({ valid: true }),
      send: async () => ({
        success: true,
        provider: 'fcm',
        externalId: 'fcm_wa_fallback_1',
        status: 'DELIVERED',
        costPaisa: 0,
        latencyMs: 4,
        mode: 'mock',
      }),
      getStatus: async (id) => ({
        externalId: id,
        status: 'DELIVERED',
        updatedAt: new Date().toISOString(),
      }),
      getQuota: async () => ({
        provider: 'fcm',
        remaining: 1000,
        limit: 1000,
        rateLimitPerSec: 1000,
        resetsAt: new Date().toISOString(),
      }),
    };

    const createdAt = new Date();
    const notif: NotificationRecord = {
      id: 'ntf-wa-1',
      event_type: 'SIPX-001',
      event_id: 'EVT-WA-1',
      correlation_id: '66666666-6666-4666-8666-666666666666',
      user_id: user.id,
      channel: 'whatsapp',
      priority: 3,
      status: 'QUEUED',
      template_id: 'SIPX-001-v1',
      template_version: 1,
      personalisation_data: {},
      rendered_content: { body: 'SIP reminder', title: 'SIP Due' },
      provider: null,
      external_id: null,
      delivery_attempts: 0,
      max_retries: 3,
      next_retry_at: null,
      delivered_at: null,
      read_at: null,
      failed_reason: null,
      cost_paisa: null,
      metadata: null,
      created_at: createdAt,
      updated_at: createdAt,
    };

    const db = createMinimalMockDb([notif as unknown as Record<string, unknown>]);
    const breakers = new CircuitBreakerManager();
    const registry = new ProviderRegistry([waProvider, pushProvider]);
    const orchestrator = new DeliveryOrchestrator(
      db,
      null,
      registry,
      breakers,
      new DndComplianceService(db, null),
      new RetryAndDlqService(db, null),
    );

    const res = await orchestrator.deliverNotification(notif, user);
    expect(res.status).toBe('SENT');
    expect(res.fallbackChannel).toBe('push');
    expect(res.provider).toBe('fcm');
    expect(breakers.getBreaker('whatsapp_cloud').getState()).toBe('CLOSED');
  });

  it('escalates CRITICAL margin call to human operations call queue when all Saga channels fail', async () => {
    const failingPush: DeliveryProvider = {
      name: 'fcm',
      channel: 'push',
      priorityOrder: 1,
      defaultCostPaisa: 0,
      getEffectiveMode: () => 'live',
      validateRecipient: async () => ({ valid: true }),
      send: async () => {
        throw new TransientError('FCM down');
      },
      getStatus: async (id) => ({
        externalId: id,
        status: 'FAILED',
        updatedAt: new Date().toISOString(),
      }),
      getQuota: async () => ({
        provider: 'fcm',
        remaining: 0,
        limit: 1000,
        rateLimitPerSec: 100,
        resetsAt: new Date().toISOString(),
      }),
    };

    const createdAt = new Date();
    const marginNotif: NotificationRecord = {
      id: 'ntf-mc-escalate',
      event_type: 'RISK-001',
      event_id: 'EVT-MC-ESC',
      correlation_id: '77777777-7777-4777-8777-777777777777',
      user_id: user.id,
      channel: 'push',
      priority: 1,
      status: 'QUEUED',
      template_id: 'RISK-001-v1',
      template_version: 1,
      personalisation_data: {},
      rendered_content: { body: 'Margin call', title: 'URGENT' },
      provider: null,
      external_id: null,
      delivery_attempts: 0,
      max_retries: 10,
      next_retry_at: null,
      delivered_at: null,
      read_at: null,
      failed_reason: null,
      cost_paisa: null,
      metadata: null,
      created_at: createdAt,
      updated_at: createdAt,
    };

    const db = createMinimalMockDb([marginNotif as unknown as Record<string, unknown>]);
    const backpressure = new BackpressureController(null);
    const orchestrator = new DeliveryOrchestrator(
      db,
      null,
      new ProviderRegistry([failingPush]),
      new CircuitBreakerManager(),
      new DndComplianceService(db, null),
      new RetryAndDlqService(db, null),
      undefined,
      backpressure,
    );

    await orchestrator.executeCriticalSaga([marginNotif], user);
    const escalations = backpressure.getManualEscalations();
    expect(escalations).toHaveLength(1);
    expect(escalations[0]?.event_type).toBe('RISK-001');
    expect(escalations[0]?.user_id).toBe(user.external_user_id);
  });
});
