import type { Knex } from 'knex';
import type Redis from 'ioredis';
import type { Server as SocketIOServer } from 'socket.io';
import { AnalyticsService } from '../../src/analytics/analyticsService';
import { buildApp } from '../../src/api/app';
import { AuthService } from '../../src/api/middleware/authMiddleware';
import { DndComplianceService } from '../../src/compliance/dnd/dndService';
import { FrequencyCapService } from '../../src/compliance/frequency-cap/frequencyCapService';
import { PrivacyAndRetentionService } from '../../src/compliance/privacyService';
import { QuietHoursService } from '../../src/compliance/quiet-hours/quietHoursService';
import { resetEnvCache } from '../../src/config/env';
import type { NotificationRecord } from '../../src/database/models/types';
import { NodemailerEmailProvider } from '../../src/delivery/providers/emailProvider';
import { ApnsPushProvider, FcmPushProvider } from '../../src/delivery/providers/fcmProvider';
import { SocketIoInAppProvider } from '../../src/delivery/providers/inAppProvider';
import {
  IvrCallProvider,
  WebhookProvider,
} from '../../src/delivery/providers/ivrAndWebhookProviders';
import { Msg91SmsProvider } from '../../src/delivery/providers/msg91Provider';
import { TwilioSmsProvider } from '../../src/delivery/providers/twilioProvider';
import { WhatsAppCloudProvider } from '../../src/delivery/providers/whatsappProvider';
import { RetryAndDlqService } from '../../src/delivery/retry/retryService';
import { EventDeduplicator } from '../../src/events/deduplication';
import { DigestAggregatorService } from '../../src/notifications/engine/digestAggregator';
import { NotificationPipelineEngine } from '../../src/notifications/engine/enrichmentPipeline';
import { PreferenceService } from '../../src/preferences/preferenceService';
import { TemplateEngine } from '../../src/templates/engine/templateEngine';
import { encryptPii, hashPiiForLookup } from '../../src/utils/crypto';
import { ConflictError, NotFoundError } from '../../src/utils/errors';
import { createLogger, withCorrelation } from '../../src/utils/logger';

function createRichMockDb(seed?: {
  notifications?: Array<Record<string, unknown>>;
  stateLogs?: Array<Record<string, unknown>>;
  consents?: Array<Record<string, unknown>>;
  dlq?: Array<Record<string, unknown>>;
}) {
  const userUuid = 'aaaa1111-1111-4111-8111-111111111111';
  const externalUserId = 'usr_partd_test_01';
  const users: Array<Record<string, unknown>> = [
    {
      id: userUuid,
      external_user_id: externalUserId,
      phone_encrypted: encryptPii('+919876500001'),
      phone_hash: hashPiiForLookup('+919876500001'),
      email_encrypted: encryptPii('partd@zethetawealth.test'),
      email_hash: hashPiiForLookup('partd@zethetawealth.test'),
      full_name: 'Part D Auditor',
      preferred_language: 'en',
      timezone: 'Asia/Kolkata',
      segment: 'retail',
      quiet_hours_start: '21:00',
      quiet_hours_end: '08:00',
      created_at: new Date(),
      updated_at: new Date(),
    },
  ];
  const notifications = seed?.notifications ?? [];
  const stateLogs = seed?.stateLogs ?? [];
  const consents = seed?.consents ?? [];
  const dlq = seed?.dlq ?? [];
  const preferences: Array<Record<string, unknown>> = [];

  const matches = (row: Record<string, unknown>, cond: Record<string, unknown>): boolean =>
    Object.entries(cond).every(([k, v]) => {
      const rv = row[k];
      if (rv instanceof Date && v instanceof Date) return rv.getTime() === v.getTime();
      return rv === v;
    });

  const tableStore = (name: string): Array<Record<string, unknown>> => {
    if (name === 'users') return users;
    if (name === 'notifications') return notifications;
    if (name === 'notification_state_log') return stateLogs;
    if (name === 'consent_records') return consents;
    if (name === 'dead_letter_queue') return dlq;
    return preferences;
  };

  const makeQb = (name: string) => {
    const store = tableStore(name);
    const qb = (
      eqFilters: Array<Record<string, unknown>> = [],
      rangeFilters: Array<{ col: string; op: string; val: Date }> = [],
      limitVal?: number,
    ) => {
      const exec = () => {
        const res = store.filter((row) => {
          const eqOk = eqFilters.length === 0 ? true : eqFilters.some((f) => matches(row, f));
          const rOk = rangeFilters.every((rf) => {
            const rv = new Date(row[rf.col] as Date).getTime();
            const tv = rf.val.getTime();
            if (rf.op === '>=') return rv >= tv;
            if (rf.op === '<=') return rv <= tv;
            if (rf.op === '<') return rv < tv;
            return true;
          });
          return eqOk && rOk;
        });
        return limitVal ? res.slice(0, limitVal) : res;
      };

      const api = {
        where(arg1: Record<string, unknown> | string, op?: string, val?: unknown) {
          if (typeof arg1 === 'string' && op && val instanceof Date) {
            return qb(eqFilters, [...rangeFilters, { col: arg1, op, val }], limitVal);
          }
          if (typeof arg1 === 'string') {
            return qb(eqFilters, rangeFilters, limitVal);
          }
          return qb([...eqFilters, arg1], rangeFilters, limitVal);
        },
        orWhere(cond: Record<string, unknown>) {
          return qb([...eqFilters, cond], rangeFilters, limitVal);
        },
        whereRaw() {
          return qb(eqFilters, rangeFilters, limitVal);
        },
        orderBy() {
          return api;
        },
        limit(n: number) {
          return qb(eqFilters, rangeFilters, n);
        },
        async first() {
          return exec()[0];
        },
        async delete() {
          return 1;
        },
        async update(updates: Record<string, unknown>) {
          const matched = exec();
          for (const r of matched) Object.assign(r, updates);
          return matched.length;
        },
        insert(data: Record<string, unknown> | Array<Record<string, unknown>>) {
          const rows = Array.isArray(data) ? data : [data];
          const runInsert = () => {
            for (const r of rows) {
              if (name === 'user_preferences') {
                const idx = preferences.findIndex(
                  (p) =>
                    p.user_id === r.user_id &&
                    p.event_category === r.event_category &&
                    p.event_type === r.event_type &&
                    p.channel === r.channel,
                );
                if (idx >= 0) {
                  preferences[idx] = { ...preferences[idx], ...r };
                  continue;
                }
              }
              store.push({
                ...r,
                created_at: (r.created_at as Date | undefined) ?? new Date(),
                updated_at: (r.updated_at as Date | undefined) ?? new Date(),
              });
            }
          };
          return {
            onConflict() {
              return {
                ignore: async () => {
                  runInsert();
                  return [1];
                },
                merge: async () => {
                  runInsert();
                  return [1];
                },
              };
            },
            then<TResult1 = number[], TResult2 = never>(
              onfulfilled?: ((value: number[]) => TResult1 | PromiseLike<TResult1>) | null,
              onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
            ) {
              runInsert();
              return Promise.resolve([1]).then(onfulfilled, onrejected);
            },
          };
        },
        then<TResult1 = Array<Record<string, unknown>>, TResult2 = never>(
          onfulfilled?:
            | ((value: Array<Record<string, unknown>>) => TResult1 | PromiseLike<TResult1>)
            | null,
          onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
        ) {
          return Promise.resolve(exec()).then(onfulfilled, onrejected);
        },
      };
      return api;
    };
    return qb();
  };

  const db = ((table: string) => makeQb(table)) as unknown as Knex;
  (
    db as unknown as { transaction: (fn: (trx: Knex) => Promise<void>) => Promise<void> }
  ).transaction = async (fn) => fn(db);

  return { db, userUuid, externalUserId, dlq, notifications, stateLogs };
}

describe('Part D Verification: Coverage Closure, Observability, Provider Paths & Mid-Delivery Preference Change', () => {
  afterEach(() => {
    delete process.env.PROVIDER_MODE;
    delete process.env.ALLOW_MOCK_FALLBACK;
    delete process.env.LOG_LEVEL;
    resetEnvCache();
  });

  it('exercises all DeliveryProvider adapters across valid, invalid, mock, quota, status & strict disabled modes', async () => {
    const baseNotif = {
      notificationId: 'ntf-prov-1',
      correlationId: 'corr-prov-1',
      userId: 'u-prov-1',
      channel: 'sms' as const,
      eventType: 'RISK-001' as const,
      priority: 1,
      recipient: '+919876543210',
      body: 'Test notification body',
      subject: 'Test Subject',
      title: 'Test Title',
      data: { key: 'val' },
    };

    const msg91 = new Msg91SmsProvider();
    const twilio = new TwilioSmsProvider();
    const email = new NodemailerEmailProvider();
    const fcm = new FcmPushProvider();
    const apns = new ApnsPushProvider();
    const wa = new WhatsAppCloudProvider();
    const ivr = new IvrCallProvider();
    const webhook = new WebhookProvider();
    const inApp = new SocketIoInAppProvider();

    const emitted: Array<{ room: string; event: string }> = [];
    inApp.attachSocketServer({
      to: (room: string) => ({
        emit: (event: string) => emitted.push({ room, event }),
      }),
    } as unknown as SocketIOServer);

    // Mock happy paths + status + quota
    expect((await msg91.send(baseNotif)).success).toBe(true);
    expect((await twilio.send(baseNotif)).success).toBe(true);
    expect((await email.send({ ...baseNotif, recipient: 'ok@zethetawealth.test' })).success).toBe(
      true,
    );
    expect((await fcm.send({ ...baseNotif, recipient: 'fcm_token_valid_1234' })).success).toBe(
      true,
    );
    expect((await apns.send({ ...baseNotif, recipient: 'apns_token_valid_1234' })).success).toBe(
      true,
    );
    expect((await wa.send(baseNotif)).success).toBe(true);
    expect((await ivr.send(baseNotif)).success).toBe(true);
    expect(
      (await webhook.send({ ...baseNotif, recipient: 'https://hooks.zethetawealth.test/cb' }))
        .success,
    ).toBe(true);
    expect((await inApp.send({ ...baseNotif, recipient: 'usr_1' })).success).toBe(true);
    expect(emitted).toHaveLength(1);

    for (const p of [msg91, twilio, email, fcm, apns, wa, ivr, webhook, inApp]) {
      const st = await p.getStatus('ext_1');
      expect(st.externalId).toBe('ext_1');
      const qt = await p.getQuota();
      expect(qt.provider).toBe(p.name);
    }

    // Invalid recipients return PERMANENT failure
    expect((await msg91.send({ ...baseNotif, recipient: 'bad' })).errorCode).toBe('INVALID_PHONE');
    expect((await twilio.send({ ...baseNotif, recipient: 'bad' })).errorCode).toBe('INVALID_PHONE');
    expect((await email.send({ ...baseNotif, recipient: 'not-an-email' })).errorCode).toBe(
      'INVALID_EMAIL',
    );
    expect((await fcm.send({ ...baseNotif, recipient: 'short' })).errorCode).toBe('INVALID_TOKEN');
    expect((await apns.send({ ...baseNotif, recipient: 'short' })).errorCode).toBe('INVALID_TOKEN');
    expect((await wa.send({ ...baseNotif, recipient: 'bad' })).errorCode).toBe(
      'INVALID_WHATSAPP_NUMBER',
    );
    expect((await ivr.send({ ...baseNotif, recipient: 'bad' })).errorCode).toBe('INVALID_PHONE');
    expect((await webhook.send({ ...baseNotif, recipient: 'not-a-url' })).errorCode).toBe(
      'INVALID_WEBHOOK_URL',
    );
    expect((await webhook.send({ ...baseNotif, recipient: 'ftp://example.com' })).errorCode).toBe(
      'INVALID_WEBHOOK_URL',
    );
    expect((await inApp.send({ ...baseNotif, recipient: '  ' })).errorCode).toBe('INVALID_USER_ID');

    // Strict production mode without credentials returns disabled/CONFIGURATION_ERROR
    process.env.NODE_ENV = 'production';
    process.env.PROVIDER_MODE = 'sandbox';
    process.env.ALLOW_MOCK_FALLBACK = 'false';
    resetEnvCache();
    expect((await msg91.send(baseNotif)).errorCode).toBe('PROVIDER_DISABLED');
    expect((await twilio.send(baseNotif)).errorCode).toBe('PROVIDER_DISABLED');
    expect((await email.send({ ...baseNotif, recipient: 'ok@zethetawealth.test' })).errorCode).toBe(
      'PROVIDER_DISABLED',
    );
    expect((await fcm.send({ ...baseNotif, recipient: 'fcm_token_valid_1234' })).errorCode).toBe(
      'PROVIDER_DISABLED',
    );
    expect((await apns.send({ ...baseNotif, recipient: 'apns_token_valid_1234' })).errorCode).toBe(
      'PROVIDER_DISABLED',
    );
    expect((await wa.send(baseNotif)).errorCode).toBe('PROVIDER_DISABLED');
    process.env.NODE_ENV = 'test';
  });

  it('exercises RetryAndDlqService failure classifications, budget exhaustion, Redis schedule, and DLQ discard', async () => {
    const now = new Date();
    const dlqId = 'dlq-entry-1';
    const ntfId = 'ntf-retry-1';
    const { db, dlq } = createRichMockDb({
      notifications: [
        {
          id: ntfId,
          event_type: 'SIPX-001',
          event_id: 'EVT-R1',
          correlation_id: 'corr-r1',
          user_id: 'u1',
          channel: 'sms',
          priority: 3,
          status: 'QUEUED',
          delivery_attempts: 0,
          max_retries: 3,
          created_at: now,
          updated_at: now,
        },
      ],
      dlq: [
        {
          id: dlqId,
          notification_id: ntfId,
          notification_created_at: now,
          failure_reason: 'Provider timeout',
          failure_classification: 'TRANSIENT',
          resolved: false,
          created_at: now,
        },
      ],
    });

    const mockRedis = {
      zadd: jest.fn(async () => 1),
      expire: jest.fn(async () => 1),
      eval: jest.fn(async () => [
        JSON.stringify({ notification_id: ntfId, created_at: now.toISOString() }),
      ]),
    } as unknown as Redis;

    const retrySvc = new RetryAndDlqService(db, mockRedis, 0.2);
    expect(retrySvc.classifyFailure({ reason: 'PROVIDER_DISABLED auth error' })).toBe(
      'CONFIGURATION_ERROR',
    );
    expect(retrySvc.classifyFailure({ reason: 'HTTP_400 INVALID_PHONE bounce' })).toBe('PERMANENT');
    expect(retrySvc.classifyFailure({ reason: 'ECONNRESET timeout' })).toBe('TRANSIENT');

    for (let i = 0; i < 25; i++) retrySvc.recordPrimarySend();
    expect(retrySvc.isRetryBudgetExhausted()).toBe(false);

    const notifRow = {
      id: ntfId,
      event_type: 'SIPX-001',
      event_id: 'EVT-R1',
      correlation_id: 'corr-r1',
      user_id: 'u1',
      channel: 'sms',
      priority: 3,
      status: 'QUEUED',
      delivery_attempts: 0,
      max_retries: 3,
      personalisation_data: {},
      created_at: now,
      updated_at: now,
    } as unknown as NotificationRecord;

    const retryRes = await retrySvc.handleFailure({
      notification: notifRow,
      provider: 'msg91',
      reason: 'HTTP 503 temporary outage',
    });
    expect(retryRes.action).toBe('RETRYING');

    const due = await retrySvc.popDueRetries(10);
    expect(due).toHaveLength(1);
    expect(due[0]?.notification_id).toBe(ntfId);

    const listAll = await retrySvc.listDlqEntries({
      resolved: false,
      classification: 'TRANSIENT',
      reason: 'timeout',
    });
    expect(listAll).toHaveLength(1);

    const discarded = await retrySvc.discardDlqEntry(dlqId, 'admin_tester');
    expect(discarded.status).toBe('discarded');
    expect(dlq[0]?.resolved).toBe(true);

    await expect(retrySvc.discardDlqEntry(dlqId, 'admin_tester')).rejects.toThrow(ConflictError);
    await expect(retrySvc.discardDlqEntry('missing-id', 'admin_tester')).rejects.toThrow(
      NotFoundError,
    );
  });

  it('verifies AnalyticsService event-sourced state-log metrics, channel/cost/language/opt-out APIs, auth refresh, click tracking & drain health', async () => {
    const now = new Date();
    const seededUserUuid = 'aaaa1111-1111-4111-8111-111111111111';
    const { db, externalUserId } = createRichMockDb({
      notifications: [
        {
          id: 'n1',
          event_type: 'TXNX-001',
          user_id: seededUserUuid,
          channel: 'sms',
          priority: 2,
          status: 'DELIVERED',
          cost_paisa: 18,
          rendered_content: { locale: 'hi' },
          created_at: new Date(now.getTime() - 2000),
          delivered_at: now,
        },
        {
          id: 'n2',
          event_type: 'MKTX-004',
          user_id: seededUserUuid,
          channel: 'email',
          priority: 5,
          status: 'FAILED',
          cost_paisa: 2,
          rendered_content: { locale: 'en' },
          created_at: now,
          delivered_at: null,
        },
      ],
      stateLogs: [
        { notification_id: 'n1', from_status: null, to_status: 'CREATED', created_at: now },
        { notification_id: 'n1', from_status: 'CREATED', to_status: 'ENRICHED', created_at: now },
        { notification_id: 'n2', from_status: null, to_status: 'CREATED', created_at: now },
      ],
      consents: [
        { user_id: seededUserUuid, channel: 'sms', granted: true, created_at: now },
        { user_id: seededUserUuid, channel: 'email', granted: false, created_at: now },
      ],
    });

    const redisStore = new Map<string, string>();
    const mockRedis = {
      get: jest.fn(async (k: string) => redisStore.get(k) ?? null),
      set: jest.fn(async (k: string, v: string) => {
        redisStore.set(k, v);
        return 'OK';
      }),
      del: jest.fn(async (...keys: string[]) => {
        let count = 0;
        for (const k of keys) {
          if (redisStore.delete(k)) count++;
        }
        return count;
      }),
      hincrby: jest.fn(async () => 1),
      hgetall: jest.fn(async () => ({ 'email:disabled': '2', 'push:enabled': '2' })),
      sadd: jest.fn(async () => 1),
      expire: jest.fn(async () => 1),
    } as unknown as Redis;

    const analytics = new AnalyticsService(db, mockRedis);
    await analytics.recordRealtimeEvent({ channel: 'sms', status: 'DELIVERED', costPaisa: 18 });
    expect((await analytics.getChannelPerformance('7d')).channels).toBeDefined();
    expect((await analytics.getOptOutTrends()).opt_out_count).toBe(1);
    expect((await analytics.getCostBreakdown('7d')).total_paisa).toBe(20);
    expect((await analytics.getLanguageDeliveryBreakdown('TXNX-001')).event_type).toBe('TXNX-001');

    const prefSvc = new PreferenceService(db, mockRedis);
    const pipeline = new NotificationPipelineEngine(
      db,
      mockRedis,
      new EventDeduplicator(mockRedis),
      prefSvc,
      new TemplateEngine(),
      new DndComplianceService(db, mockRedis),
      new FrequencyCapService(mockRedis),
      new QuietHoursService(mockRedis),
    );
    const authSvc = new AuthService(mockRedis);

    // Day 13 Edge Case: user changes preferences mid-delivery (MKTX disables email, leaves push)
    const beforePref = await prefSvc.resolveEffectiveChannels(externalUserId, 'MKTX-004');
    expect(beforePref.channels).toContain('email');
    await prefSvc.updateCategoryPreferences(externalUserId, {
      category: 'MKTX',
      channels: { sms: false, email: false, push: true, whatsapp: false, in_app: true },
      digest_mode: 'immediate',
    });
    const afterPref = await prefSvc.resolveEffectiveChannels(externalUserId, 'MKTX-004');
    expect(afterPref.channels).not.toContain('email');
    expect(afterPref.channels).toContain('push');
    // Regulatory TXNX-001 still overrides disabled channels
    await prefSvc.updateCategoryPreferences(externalUserId, {
      category: 'TXNX',
      channels: { sms: false, email: false, push: false, whatsapp: false, in_app: false },
      digest_mode: 'immediate',
    });
    const txnxReg = await prefSvc.resolveEffectiveChannels(externalUserId, 'TXNX-001');
    expect(txnxReg.regulatory_override_applied).toBe(true);
    expect(txnxReg.channels).toContain('sms');

    let draining = false;
    const app = await buildApp({
      db,
      redis: mockRedis,
      pipeline,
      preferenceService: prefSvc,
      analyticsService: analytics,
      authService: authSvc,
      isShuttingDown: () => draining,
    });

    // Token issuance + refresh rotation
    const tokenRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/token',
      payload: { subject: 'partd_admin', role: 'ADMIN' },
    });
    expect(tokenRes.statusCode).toBe(200);
    const { access_token, refresh_token } = tokenRes.json();

    const refreshRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      payload: { refresh_token },
    });
    expect(refreshRes.statusCode).toBe(200);

    // New Part D & Analytics endpoints
    for (const url of [
      '/api/v1/analytics/channel-performance',
      '/api/v1/analytics/opt-out-trends',
      '/api/v1/analytics/costs',
      '/api/v1/analytics/state-log',
      '/api/v1/analytics/preferences',
    ]) {
      const r = await app.inject({
        method: 'GET',
        url,
        headers: { authorization: `Bearer ${access_token}` },
      });
      expect(r.statusCode).toBe(200);
    }

    const clickRes = await app.inject({ method: 'GET', url: '/api/v1/track/click/ntf-click-1' });
    expect(clickRes.statusCode).toBe(200);
    expect(clickRes.json().tracked).toBe(true);

    // Ready vs Draining readiness probe
    expect((await app.inject({ method: 'GET', url: '/health/ready' })).statusCode).toBe(200);
    draining = true;
    const drainRes = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(drainRes.statusCode).toBe(503);
    expect(drainRes.json().status).toBe('draining');

    await app.close();

    // Privacy scrubber + NotFound check & structured logger PII redaction
    const privacy = new PrivacyAndRetentionService(db, mockRedis);
    expect(await privacy.scrubExpiredNotificationContent(90)).toBeGreaterThanOrEqual(0);
    await expect(privacy.eraseUserData('non_existent_user')).rejects.toThrow(NotFoundError);

    process.env.LOG_LEVEL = 'debug';
    resetEnvCache();
    const customLog = createLogger('part-d-audit');
    const corrLog = withCorrelation('corr-partd-999');
    expect(() =>
      corrLog.info(
        { phone: '+919876543210', email: 'manav@zethetawealth.test', tags: ['a', 'b'] },
        'PII safe',
      ),
    ).not.toThrow();
    expect(customLog).toBeDefined();
  });

  it('batches 3+ capped/deferred notifications into a single digest push via DigestAggregatorService and warns on disabled MKTX email', async () => {
    const { db, externalUserId } = createRichMockDb();
    const prefSvc = new PreferenceService(db, null);
    const prefRes = await prefSvc.updateCategoryPreferences(externalUserId, {
      category: 'MKTX',
      channels: { sms: false, email: false, push: true, whatsapp: false, in_app: true },
      digest_mode: 'daily',
    });
    expect(
      prefRes.warnings.some((w) => w.includes('EMAIL disabled for MKTX') && w.includes('MKTX-005')),
    ).toBe(true);

    const aggregator = new DigestAggregatorService(null, 3);
    await aggregator.enqueue('u-dig-1', {
      notification_id: 'n-d-1',
      event_type: 'MKTX-003',
      reason: 'category_hourly',
      queued_at: new Date().toISOString(),
    });
    await aggregator.enqueue('u-dig-1', {
      notification_id: 'n-d-2',
      event_type: 'MKTX-004',
      reason: 'BUDGET_EXHAUSTED_DIGEST',
      queued_at: new Date().toISOString(),
    });
    expect(await aggregator.buildDigestPushIfReady('u-dig-1')).toBeNull();

    await aggregator.enqueue('u-dig-1', {
      notification_id: 'n-d-3',
      event_type: 'SIPX-004',
      reason: 'QUIET_HOURS_DEFERRED',
      queued_at: new Date().toISOString(),
    });
    const batch = await aggregator.buildDigestPushIfReady('u-dig-1');
    expect(batch).not.toBeNull();
    expect(batch?.channel).toBe('push');
    expect(batch?.count).toBe(3);
    expect(batch?.notification_ids).toEqual(['n-d-1', 'n-d-2', 'n-d-3']);
    expect(await aggregator.getQueuedItems('u-dig-1')).toHaveLength(0);
  });
});
