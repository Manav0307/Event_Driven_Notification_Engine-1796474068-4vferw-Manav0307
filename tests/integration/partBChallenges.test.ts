import type { Knex } from 'knex';
import type Redis from 'ioredis';
import { AnalyticsService } from '../../src/analytics/analyticsService';
import { buildApp } from '../../src/api/app';
import { AuthService } from '../../src/api/middleware/authMiddleware';
import { ComplianceAuditService } from '../../src/compliance/auditService';
import { DndComplianceService } from '../../src/compliance/dnd/dndService';
import { FrequencyCapService } from '../../src/compliance/frequency-cap/frequencyCapService';
import { QuietHoursService } from '../../src/compliance/quiet-hours/quietHoursService';
import type { NotificationRecord } from '../../src/database/models/types';
import { CircuitBreakerManager } from '../../src/delivery/circuit-breaker/circuitBreaker';
import { DeliveryOrchestrator } from '../../src/delivery/deliveryOrchestrator';
import { ProviderHealthMonitor } from '../../src/delivery/providers/healthMonitor';
import { ProviderRegistry } from '../../src/delivery/providers/providerRegistry';
import type { DeliveryProvider } from '../../src/delivery/providers/types';
import { RetryAndDlqService } from '../../src/delivery/retry/retryService';
import { EventDeduplicator } from '../../src/events/deduplication';
import { createTestEvent } from '../../src/events/factory';
import { validateIngestEvent } from '../../src/events/validators/event.validator';
import { EmergencyBroadcastDispatcher } from '../../src/notifications/engine/emergencyDispatcher';
import { NotificationPipelineEngine } from '../../src/notifications/engine/enrichmentPipeline';
import { PreferenceService } from '../../src/preferences/preferenceService';
import { TemplateEngine } from '../../src/templates/engine/templateEngine';
import { encryptPii, hashPiiForLookup } from '../../src/utils/crypto';
import { TransientError } from '../../src/utils/errors';

function createPartBMockDb() {
  const locales = ['en', 'hi', 'mr', 'ta', 'te'] as const;
  const users: Array<Record<string, unknown>> = locales.map((lang, idx) => ({
    id: `33333333-3333-4333-8333-33333333333${idx}`,
    external_user_id: `usr_lang_${lang}`,
    phone_encrypted: encryptPii(`+91987650000${idx}`),
    phone_hash: hashPiiForLookup(`+91987650000${idx}`),
    email_encrypted: encryptPii(`user_${lang}@zethetawealth.test`),
    email_hash: hashPiiForLookup(`user_${lang}@zethetawealth.test`),
    full_name: `Investor ${lang.toUpperCase()}`,
    preferred_language: lang,
    timezone: 'Asia/Kolkata',
    segment: 'premium',
    quiet_hours_start: '21:00',
    quiet_hours_end: '08:00',
    created_at: new Date(),
    updated_at: new Date(),
  }));

  const notifications: Array<Record<string, unknown>> = [];
  const stateLogs: Array<Record<string, unknown>> = [];
  const preferences: Array<Record<string, unknown>> = [];
  const consents: Array<Record<string, unknown>> = users.map((u, idx) => ({
    id: `consent_${idx}`,
    user_id: u.id,
    channel: 'sms',
    event_category: '*',
    consent_type: 'TRAI_CATEGORY_1',
    granted: true,
    consent_text: 'Consented',
    created_at: new Date(),
  }));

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
            if (op !== '>=' && op !== '<=' && op !== '<') {
              return qb([...andFilters, { [condOrCol]: op }], orFilters, rangePredicates);
            }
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
        orderBy() {
          return apply();
        },
        async first() {
          return apply()[0];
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

  return { db, users, notifications };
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

describe('Part B Phase 1 Challenges: Provider Outage, Compliance Audit, Storm Dedup & 5-Lang Emergency', () => {
  it('Challenge 2: reroutes non-critical SMS to WhatsApp when all SMS providers fail and monitors provider health', async () => {
    const { db, notifications } = createPartBMockDb();
    const redis = createMockRedis();

    const deadSms: DeliveryProvider = {
      name: 'msg91',
      channel: 'sms',
      priorityOrder: 1,
      defaultCostPaisa: 18,
      getEffectiveMode: () => 'live',
      validateRecipient: async () => ({ valid: true }),
      send: async () => {
        throw new TransientError('MSG91 outage 503');
      },
      getStatus: async (id) => ({
        externalId: id,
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

    const whatsappMock: DeliveryProvider = {
      name: 'whatsapp_cloud',
      channel: 'whatsapp',
      priorityOrder: 1,
      defaultCostPaisa: 45,
      getEffectiveMode: () => 'mock',
      validateRecipient: async () => ({ valid: true }),
      send: async () => ({
        success: true,
        provider: 'whatsapp_cloud',
        externalId: 'wamid_fallback_1',
        status: 'SENT',
        costPaisa: 45,
        latencyMs: 10,
        mode: 'mock',
      }),
      getStatus: async (id) => ({
        externalId: id,
        status: 'DELIVERED',
        updatedAt: new Date().toISOString(),
      }),
      getQuota: async () => ({
        provider: 'whatsapp_cloud',
        remaining: 1000,
        limit: 1000,
        rateLimitPerSec: 80,
        resetsAt: new Date().toISOString(),
      }),
    };

    const registry = new ProviderRegistry([deadSms, whatsappMock]);
    const breakers = new CircuitBreakerManager({ failureThreshold: 2 });
    const monitor = new ProviderHealthMonitor(registry, breakers);
    const health = await monitor.checkAll();
    expect(health.find((h) => h.provider === 'msg91')?.healthy).toBe(false);

    const dnd = new DndComplianceService(db, redis);
    const retry = new RetryAndDlqService(db, redis);
    const orchestrator = new DeliveryOrchestrator(db, redis, registry, breakers, dnd, retry);
    const pref = new PreferenceService(db, redis);
    const pipeline = new NotificationPipelineEngine(
      db,
      redis,
      new EventDeduplicator(redis),
      pref,
      new TemplateEngine(),
      dnd,
      new FrequencyCapService(redis),
      new QuietHoursService(redis),
    );

    // Non-critical HIGH TXNX-001 SMS falls back to WhatsApp when SMS provider throws transient outage
    await pipeline.ingestEvent(
      validateIngestEvent(createTestEvent('TXNX-001', { user_id: 'usr_lang_en' })),
    );
    const smsNotif = notifications.find(
      (n) => n.channel === 'sms',
    ) as unknown as NotificationRecord;
    const userCtx = await pipeline.resolveUserContext('usr_lang_en');
    const result = await orchestrator.deliverNotification(smsNotif, userCtx);

    expect(result.status).toBe('SENT');
    expect(result.fallbackChannel).toBe('whatsapp');
    expect(result.provider).toBe('whatsapp_cloud');
  });

  it('Challenge 4: deduplicates 500 identical storm events in 10s to 1 pass-through and generates incident report', async () => {
    const redis = createMockRedis();
    const dedup = new EventDeduplicator(redis, 300);

    let passed = 0;
    let dropped = 0;
    const nowIso = new Date().toISOString();
    for (let i = 0; i < 500; i++) {
      const key = dedup.buildKey({
        eventType: 'MKTX-001',
        userId: 'usr_storm',
        sourceEntityId: 'RELIANCE',
        timestampIso: nowIso,
      });
      const res = await dedup.checkAndMark(key, 'MKTX-001');
      if (res.isDuplicate) dropped++;
      else passed++;
    }

    expect(passed).toBe(1);
    expect(dropped).toBe(499);

    const report = dedup.generateStormIncidentReport();
    expect(report.events_received).toBe(500);
    expect(report.events_deduplicated).toBe(499);
    expect(report.events_passed_through).toBe(1);
    expect(report.incident_detected).toBe(true);
  });

  it('Challenge 3 & 5: exposes 90-day TRAI Compliance Audit API (JSON/CSV) and dispatches 5-language REGX-005 emergency notice', async () => {
    const { db, users } = createPartBMockDb();
    const redis = createMockRedis();
    const dnd = new DndComplianceService(db, redis);
    const pref = new PreferenceService(db, redis);
    const dedup = new EventDeduplicator(redis);
    const pipeline = new NotificationPipelineEngine(
      db,
      redis,
      dedup,
      pref,
      new TemplateEngine(),
      dnd,
      new FrequencyCapService(redis),
      new QuietHoursService(redis),
    );
    const emergency = new EmergencyBroadcastDispatcher(pipeline);
    const audit = new ComplianceAuditService(db);
    const analytics = new AnalyticsService(db, redis);
    const auth = new AuthService(redis);
    const operatorToken = auth.issueTokenPair('auditor', 'OPERATOR').access_token;

    // Dispatch REGX-005 in all 5 languages, prioritising margin-position holders
    const recipients = users.map((u, idx) => ({
      user: {
        id: u.id as string,
        external_user_id: u.external_user_id as string,
        preferred_language: u.preferred_language as 'en' | 'hi' | 'mr' | 'ta' | 'te',
      },
      hasActiveMarginPosition: idx % 2 === 0,
    }));

    const dispatchSummary = await emergency.dispatchEmergencyNotice({
      recipients,
      changeSummary: 'RBI repo rate hiked by 25 bps',
      userImpact: 'Margin lending rates revised',
      effectiveDate: '2026-12-05',
    });

    expect(dispatchSummary.total_targeted).toBe(5);
    expect(dispatchSummary.margin_priority_users).toBe(3);
    expect(dispatchSummary.estimated_cluster_throughput_per_sec).toBe(292);
    expect(dispatchSummary.by_language.hi.queued).toBe(1);
    expect(dispatchSummary.by_language.te.queued).toBe(1);

    // Also ingest a critical SMS for compliance audit verification
    await pipeline.ingestEvent(
      validateIngestEvent(createTestEvent('RISK-001', { user_id: 'usr_lang_en' })),
    );

    const app = await buildApp({
      db,
      redis,
      pipeline,
      preferenceService: pref,
      analyticsService: analytics,
      complianceAuditService: audit,
      deduplicator: dedup,
      authService: auth,
    });

    const auditJson = await app.inject({
      method: 'GET',
      url: '/api/v1/compliance/audit-report?days=90',
      headers: { Authorization: `Bearer ${operatorToken}` },
    });
    expect(auditJson.statusCode).toBe(200);
    expect(auditJson.json().summary.total_sms_notifications).toBeGreaterThanOrEqual(1);
    expect(auditJson.json().summary.promotional_violations).toBe(0);

    const auditCsv = await app.inject({
      method: 'GET',
      url: '/api/v1/compliance/audit-report?days=90&format=csv',
      headers: { Authorization: `Bearer ${operatorToken}` },
    });
    expect(auditCsv.statusCode).toBe(200);
    expect(auditCsv.body).toContain('notification_id,event_type,user_id');

    const langRes = await app.inject({
      method: 'GET',
      url: '/api/v1/analytics/languages?event_type=REGX-005',
      headers: { Authorization: `Bearer ${operatorToken}` },
    });
    expect(langRes.statusCode).toBe(200);
    expect(Object.keys(langRes.json().by_language)).toEqual(
      expect.arrayContaining(['en', 'hi', 'mr', 'ta', 'te']),
    );

    const stormRes = await app.inject({
      method: 'GET',
      url: '/api/v1/analytics/dedup-incidents',
      headers: { Authorization: `Bearer ${operatorToken}` },
    });
    expect(stormRes.statusCode).toBe(200);
    expect(stormRes.json().events_passed_through).toBeGreaterThanOrEqual(5);

    await app.close();
  });
});
