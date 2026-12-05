import type { Knex } from 'knex';
import type Redis from 'ioredis';
import { AnalyticsService } from '../../src/analytics/analyticsService';
import { buildApp } from '../../src/api/app';
import { AuthService } from '../../src/api/middleware/authMiddleware';
import { SlidingWindowRateLimiter } from '../../src/api/middleware/rateLimiter';
import { computeWebhookHmac } from '../../src/api/middleware/webhookAuth';
import { DndComplianceService } from '../../src/compliance/dnd/dndService';
import { FrequencyCapService } from '../../src/compliance/frequency-cap/frequencyCapService';
import { PrivacyAndRetentionService } from '../../src/compliance/privacyService';
import { QuietHoursService } from '../../src/compliance/quiet-hours/quietHoursService';
import type { NotificationRecord } from '../../src/database/models/types';
import { CircuitBreakerManager } from '../../src/delivery/circuit-breaker/circuitBreaker';
import { DeliveryOrchestrator } from '../../src/delivery/deliveryOrchestrator';
import { ProviderRegistry } from '../../src/delivery/providers/providerRegistry';
import type { DeliveryProvider } from '../../src/delivery/providers/types';
import { RetryAndDlqService } from '../../src/delivery/retry/retryService';
import { EventDeduplicator } from '../../src/events/deduplication';
import { createTestEvent } from '../../src/events/factory';
import { NotificationPipelineEngine } from '../../src/notifications/engine/enrichmentPipeline';
import { PreferenceService } from '../../src/preferences/preferenceService';
import { TemplateEngine } from '../../src/templates/engine/templateEngine';
import { encryptPii, hashPiiForLookup } from '../../src/utils/crypto';
import { TransientError } from '../../src/utils/errors';

function createPhase2MockDb() {
  const userUuid = '22222222-2222-4222-8222-222222222222';
  const externalUserId = 'usr_a1b2c3d4-e5f6-7890-abcd-ef1234567890';
  const users: Array<Record<string, unknown>> = [
    {
      id: userUuid,
      external_user_id: externalUserId,
      phone_encrypted: encryptPii('+919876543210'),
      phone_hash: hashPiiForLookup('+919876543210'),
      email_encrypted: encryptPii('manav@wealthbridge.test'),
      email_hash: hashPiiForLookup('manav@wealthbridge.test'),
      full_name: 'Manav Motiramani',
      preferred_language: 'en',
      timezone: 'Asia/Kolkata',
      segment: 'premium',
      quiet_hours_start: '21:00',
      quiet_hours_end: '08:00',
      created_at: new Date(),
      updated_at: new Date(),
    },
  ];
  const notifications: Array<Record<string, unknown>> = [];
  const stateLogs: Array<Record<string, unknown>> = [];
  const preferences: Array<Record<string, unknown>> = [];
  const dlq: Array<Record<string, unknown>> = [];
  const consents: Array<Record<string, unknown>> = [];

  const matches = (row: Record<string, unknown>, cond: Record<string, unknown>): boolean =>
    Object.entries(cond).every(([k, v]) => {
      const rv = row[k];
      if (rv instanceof Date && v instanceof Date) return rv.getTime() === v.getTime();
      return rv === v;
    });

  const makeTable = (name: string) => {
    const store =
      name === 'users'
        ? users
        : name === 'notifications'
          ? notifications
          : name === 'notification_state_log'
            ? stateLogs
            : name === 'dead_letter_queue'
              ? dlq
              : name === 'consent_records'
                ? consents
                : preferences;

    const qb = (
      andFilters: Array<Record<string, unknown>> = [],
      orFilters: Array<Record<string, unknown>> = [],
      rangePredicates: Array<(r: Record<string, unknown>) => boolean> = [],
    ) => {
      const apply = () =>
        store.filter((row) => {
          const andOk = andFilters.every((f) => matches(row, f));
          const orOk = orFilters.length === 0 || orFilters.some((f) => matches(row, f));
          const rangeOk = rangePredicates.every((p) => p(row));
          return (
            (andFilters.length > 0 ? andOk : true) &&
            (orFilters.length > 0 ? orOk : true) &&
            rangeOk
          );
        });

      return {
        where(condOrCol: Record<string, unknown> | string, op?: string, val?: unknown) {
          if (typeof condOrCol === 'string') {
            return qb(andFilters, orFilters, [
              ...rangePredicates,
              (r) => {
                const rv = r[condOrCol];
                const lhs = rv instanceof Date ? rv.getTime() : rv;
                const rhs = val instanceof Date ? val.getTime() : val;
                if (op === '>=') return (lhs as number) >= (rhs as number);
                if (op === '<=') return (lhs as number) <= (rhs as number);
                if (op === '<') return (lhs as number) < (rhs as number);
                return lhs === rhs;
              },
            ]);
          }
          return qb([...andFilters, condOrCol], orFilters, rangePredicates);
        },
        orWhere(cond: Record<string, unknown>) {
          return qb(andFilters, [...orFilters, cond], rangePredicates);
        },
        whereRaw() {
          return qb(andFilters, orFilters, rangePredicates);
        },
        orderBy() {
          return {
            limit: async (n: number) => apply().slice(0, n),
            first: async () => apply()[0],
            then: (resolve: (v: Array<Record<string, unknown>>) => void) => resolve(apply()),
          };
        },
        limit: async (n: number) => apply().slice(0, n),
        async first() {
          return apply()[0];
        },
        async delete() {
          const matched = apply();
          for (const m of matched) {
            const i = store.indexOf(m);
            if (i >= 0) store.splice(i, 1);
          }
          return matched.length;
        },
        async update(updates: Record<string, unknown>) {
          const matched = apply();
          for (const r of matched) Object.assign(r, updates);
          return matched.length;
        },
        insert(data: Record<string, unknown> | Array<Record<string, unknown>>) {
          const rows = Array.isArray(data) ? data : [data];
          const exec = () => {
            for (const r of rows) {
              store.push({
                ...r,
                created_at: (r.created_at as Date | undefined) ?? new Date(),
                updated_at: (r.updated_at as Date | undefined) ?? new Date(),
              });
            }
          };
          return {
            onConflict: () => ({ ignore: async () => exec(), merge: async () => exec() }),
            then: (resolve: (v: number[]) => void) => {
              exec();
              resolve([rows.length]);
            },
          };
        },
        then: (resolve: (v: Array<Record<string, unknown>>) => void) => resolve(apply()),
      };
    };
    return qb();
  };

  const db = ((table: string) => makeTable(table)) as unknown as Knex;
  (
    db as unknown as { transaction: (fn: (trx: Knex) => Promise<void>) => Promise<void> }
  ).transaction = async (fn) => fn(db);

  return { db, users, notifications, dlq, externalUserId };
}

function createMockRedis(): Redis {
  const kv = new Map<string, string>();
  return {
    get: async (k: string) => kv.get(k) ?? null,
    set: async (k: string, v: string, ...args: unknown[]) => {
      if (args.includes('NX') && kv.has(k)) return null;
      kv.set(k, v);
      return 'OK';
    },
    del: async (...keys: string[]) => {
      let c = 0;
      for (const k of keys) if (kv.delete(k)) c++;
      return c;
    },
    hincrby: async () => 1,
    eval: async () => [1, 'ok', 0, 1],
    zadd: async () => 1,
    expire: async () => 1,
    zcard: async () => 1,
  } as unknown as Redis;
}

describe('Phase 2 End-to-End Flow: Failover, DLR Webhook, DLQ RBAC, Analytics & GDPR Erasure', () => {
  it('completes full lifecycle with MSG91 outage -> Twilio failover -> DLR webhook -> Analytics -> DLQ & GDPR', async () => {
    const { db, users, notifications, dlq, externalUserId } = createPhase2MockDb();
    const redis = createMockRedis();

    // Inject failing primary MSG91 provider to test failover to Twilio
    const failingMsg91: DeliveryProvider = {
      name: 'msg91',
      channel: 'sms',
      priorityOrder: 1,
      defaultCostPaisa: 18,
      getEffectiveMode: () => 'live',
      validateRecipient: async () => ({ valid: true }),
      send: async () => {
        throw new TransientError('MSG91 503 Service Unavailable');
      },
      getStatus: async (externalId) => ({
        externalId,
        status: 'FAILED',
        updatedAt: new Date().toISOString(),
      }),
      getQuota: async () => ({
        provider: 'msg91',
        remaining: 0,
        limit: 1000,
        rateLimitPerSec: 100,
        resetsAt: new Date().toISOString(),
      }),
    };

    const workingTwilio: DeliveryProvider = {
      name: 'twilio',
      channel: 'sms',
      priorityOrder: 2,
      defaultCostPaisa: 24,
      getEffectiveMode: () => 'mock',
      validateRecipient: async () => ({ valid: true }),
      send: async () => ({
        success: true,
        provider: 'twilio',
        externalId: 'SM_failover_123',
        status: 'SENT',
        costPaisa: 24,
        latencyMs: 12,
        mode: 'mock',
      }),
      getStatus: async (externalId) => ({
        externalId,
        status: 'DELIVERED',
        updatedAt: new Date().toISOString(),
      }),
      getQuota: async () => ({
        provider: 'twilio',
        remaining: 5000,
        limit: 5000,
        rateLimitPerSec: 100,
        resetsAt: new Date().toISOString(),
      }),
    };

    const fallbackPush: DeliveryProvider = {
      name: 'fcm',
      channel: 'push',
      priorityOrder: 1,
      defaultCostPaisa: 0,
      getEffectiveMode: () => 'mock',
      validateRecipient: async () => ({ valid: true }),
      send: async () => ({
        success: true,
        provider: 'fcm',
        externalId: 'fcm_123',
        status: 'DELIVERED',
        costPaisa: 0,
        latencyMs: 5,
        mode: 'mock',
      }),
      getStatus: async (externalId) => ({
        externalId,
        status: 'DELIVERED',
        updatedAt: new Date().toISOString(),
      }),
      getQuota: async () => ({
        provider: 'fcm',
        remaining: 10000,
        limit: 10000,
        rateLimitPerSec: 1000,
        resetsAt: new Date().toISOString(),
      }),
    };

    const providerRegistry = new ProviderRegistry([failingMsg91, workingTwilio, fallbackPush]);
    const circuitBreakers = new CircuitBreakerManager({ failureThreshold: 2 });
    const dndService = new DndComplianceService(db, redis);
    const retryAndDlq = new RetryAndDlqService(db, redis);
    const orchestrator = new DeliveryOrchestrator(
      db,
      redis,
      providerRegistry,
      circuitBreakers,
      dndService,
      retryAndDlq,
    );
    const preferenceService = new PreferenceService(db, redis);
    const pipeline = new NotificationPipelineEngine(
      db,
      redis,
      new EventDeduplicator(redis),
      preferenceService,
      new TemplateEngine(),
      dndService,
      new FrequencyCapService(redis),
      new QuietHoursService(redis),
    );
    const analyticsService = new AnalyticsService(db, redis);
    const privacyService = new PrivacyAndRetentionService(db, redis);
    const authService = new AuthService(redis);
    const rateLimiter = new SlidingWindowRateLimiter(redis);

    const app = await buildApp({
      db,
      redis,
      pipeline,
      preferenceService,
      analyticsService,
      retryAndDlq,
      orchestrator,
      privacyService,
      providerRegistry,
      circuitBreakers,
      authService,
      rateLimiter,
    });

    const serviceToken = authService.issueTokenPair('margin_svc', 'SERVICE').access_token;
    const operatorToken = authService.issueTokenPair('ops_viewer', 'OPERATOR').access_token;
    const adminToken = authService.issueTokenPair('sys_admin', 'ADMIN').access_token;

    // 1. Ingest RISK-001 (requires SERVICE or ADMIN JWT)
    const unauthRes = await app.inject({
      method: 'POST',
      url: '/api/v1/events',
      payload: createTestEvent('RISK-001', { user_id: externalUserId }),
    });
    expect(unauthRes.statusCode).toBe(401);

    const ingestRes = await app.inject({
      method: 'POST',
      url: '/api/v1/events',
      headers: { Authorization: `Bearer ${serviceToken}` },
      payload: createTestEvent('RISK-001', {
        user_id: externalUserId,
        idempotency_key: 'e2e-risk-001',
      }),
    });
    expect(ingestRes.statusCode).toBe(202);

    // 2. Deliver queued SMS -> MSG91 fails -> automatic failover to Twilio
    const userCtx = await pipeline.resolveUserContext(externalUserId);
    const smsNotif = notifications.find(
      (n) => n.channel === 'sms',
    ) as unknown as NotificationRecord;
    const deliverRes = await orchestrator.deliverNotification(smsNotif, userCtx);
    expect(deliverRes.status).toBe('SENT');
    expect(deliverRes.provider).toBe('twilio');
    expect(deliverRes.failoverUsed).toBe(true);

    // 3. Re-deliver same notification -> idempotency skips duplicate
    const dupDeliver = await orchestrator.deliverNotification(smsNotif, userCtx);
    expect(dupDeliver.status).toBe('SKIPPED_DUPLICATE');

    // 4. Signed DLR webhook marks SMS as DELIVERED
    const dlrPayload = { external_id: 'SM_failover_123', status: 'DELIVERED' };
    const sig = computeWebhookHmac(JSON.stringify(dlrPayload), 'dev_twilio_webhook_secret');
    const dlrRes = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/dlr/twilio',
      headers: { 'x-webhook-signature': `sha256=${sig}` },
      payload: dlrPayload,
    });
    expect(dlrRes.statusCode).toBe(200);
    expect(dlrRes.json().updated).toBe(true);

    // 5. Force a permanent failure to DLQ, verify OPERATOR can read but cannot retry (403), ADMIN can retry
    const emailNotif = notifications.find(
      (n) => n.channel === 'push',
    ) as unknown as NotificationRecord;
    await retryAndDlq.moveToDlq({
      notification: emailNotif,
      provider: 'fcm',
      reason: 'INVALID_TOKEN',
      classification: 'PERMANENT',
      attempts: 1,
      actor: 'push_worker',
    });
    expect(dlq.length).toBe(1);

    const dlqListRes = await app.inject({
      method: 'GET',
      url: '/api/v1/dlq?resolved=false',
      headers: { Authorization: `Bearer ${operatorToken}` },
    });
    expect(dlqListRes.statusCode).toBe(200);
    expect(dlqListRes.json().count).toBe(1);

    const dlqId = dlq[0]!.id as string;
    const forbiddenRetry = await app.inject({
      method: 'POST',
      url: `/api/v1/dlq/${dlqId}/retry`,
      headers: { Authorization: `Bearer ${operatorToken}` },
    });
    expect(forbiddenRetry.statusCode).toBe(403);

    const adminRetry = await app.inject({
      method: 'POST',
      url: `/api/v1/dlq/${dlqId}/retry`,
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(adminRetry.statusCode).toBe(200);
    expect(adminRetry.json().status).toBe('requeued');

    // 6. Analytics & Observability endpoints
    const analyticsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/analytics/delivery-rates?period=7d&channel=all',
      headers: { Authorization: `Bearer ${operatorToken}` },
    });
    expect(analyticsRes.statusCode).toBe(200);
    expect(analyticsRes.json().summary.total_delivered).toBeGreaterThanOrEqual(1);

    const metricsRes = await app.inject({ method: 'GET', url: '/metrics' });
    expect(metricsRes.statusCode).toBe(200);
    expect(metricsRes.body).toContain('notification_delivery_total');

    const healthRes = await app.inject({ method: 'GET', url: '/health' });
    expect(healthRes.statusCode).toBe(200);
    expect(healthRes.json().status).toBe('ok');

    // 7. GDPR erasure anonymises PII & notification payloads
    const eraseRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${externalUserId}/data`,
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(eraseRes.statusCode).toBe(200);
    expect(users[0]!.full_name).toBe('ANONYMISED_USER');
    expect((notifications[0]!.personalisation_data as Record<string, unknown>).anonymised).toBe(
      true,
    );

    await app.close();
  });
});
