import type { Knex } from 'knex';
import { AnalyticsService } from '../../src/analytics/analyticsService';
import { buildApp } from '../../src/api/app';
import { AuthService } from '../../src/api/middleware/authMiddleware';
import { DndComplianceService } from '../../src/compliance/dnd/dndService';
import { FrequencyCapService } from '../../src/compliance/frequency-cap/frequencyCapService';
import { NotificationBudgetService } from '../../src/compliance/frequency-cap/notificationBudget';
import { QuietHoursService } from '../../src/compliance/quiet-hours/quietHoursService';
import { EventDeduplicator } from '../../src/events/deduplication';
import { createTestEvent } from '../../src/events/factory';
import { validateIngestEvent } from '../../src/events/validators/event.validator';
import { NotificationPipelineEngine } from '../../src/notifications/engine/enrichmentPipeline';
import type {
  QueuePublisher,
  QueuedDeliveryMessage,
} from '../../src/notifications/routing/rabbitmqPublisher';
import { PreferenceService } from '../../src/preferences/preferenceService';
import { TemplateEngine } from '../../src/templates/engine/templateEngine';
import { encryptPii, hashPiiForLookup } from '../../src/utils/crypto';

function createInMemoryDbForPhase2() {
  const userUuid = '99999999-9999-4999-8999-999999999999';
  const externalUserId = 'usr_partc2_integ_01';
  const phone = '+919898989898';
  const email = 'integc2@zethetawealth.test';

  const users: Array<Record<string, unknown>> = [
    {
      id: userUuid,
      external_user_id: externalUserId,
      phone_encrypted: encryptPii(phone),
      phone_hash: hashPiiForLookup(phone),
      email_encrypted: encryptPii(email),
      email_hash: hashPiiForLookup(email),
      full_name: 'Zetheta Integration User',
      preferred_language: 'en',
      timezone: 'Asia/Kolkata',
      segment: 'retail',
      quiet_hours_start: '21:00',
      quiet_hours_end: '08:00',
      created_at: new Date(),
      updated_at: new Date(),
    },
  ];
  const notifications: Array<Record<string, unknown>> = [];
  const stateLogs: Array<Record<string, unknown>> = [];

  const matches = (row: Record<string, unknown>, cond: Record<string, unknown>): boolean =>
    Object.entries(cond).every(([k, v]) => {
      const rv = row[k];
      if (rv instanceof Date && v instanceof Date) return rv.getTime() === v.getTime();
      return rv === v;
    });

  const makeTable = (name: string) => {
    const store = name === 'users' ? users : name === 'notifications' ? notifications : stateLogs;

    const qb = (
      eqFilters: Array<Record<string, unknown>> = [],
      rangeFilters: Array<{ col: string; op: string; val: Date }> = [],
    ) => {
      const runFilter = () =>
        store.filter((row) => {
          const eqOk = eqFilters.length === 0 ? true : eqFilters.some((f) => matches(row, f));
          const rangeOk = rangeFilters.every((rf) => {
            const rv = new Date(row[rf.col] as Date).getTime();
            const tv = rf.val.getTime();
            return rf.op === '>=' ? rv >= tv : rv <= tv;
          });
          return eqOk && rangeOk;
        });

      const api = {
        where(arg1: Record<string, unknown> | string, op?: string, val?: Date) {
          if (typeof arg1 === 'string' && op && val) {
            return qb(eqFilters, [...rangeFilters, { col: arg1, op, val }]);
          }
          return qb([...eqFilters, arg1 as Record<string, unknown>], rangeFilters);
        },
        orWhere(cond: Record<string, unknown>) {
          return qb([...eqFilters, cond], rangeFilters);
        },
        async first() {
          return runFilter()[0];
        },
        async update(updates: Record<string, unknown>) {
          const matched = store.filter((row) => eqFilters.every((f) => matches(row, f)));
          for (const row of matched) Object.assign(row, updates);
          return matched.length;
        },
        insert: async (data: Record<string, unknown> | Array<Record<string, unknown>>) => {
          const rows = Array.isArray(data) ? data : [data];
          for (const r of rows) {
            store.push({
              ...r,
              created_at: (r.created_at as Date | undefined) ?? new Date(),
              updated_at: (r.updated_at as Date | undefined) ?? new Date(),
            });
          }
          return [1];
        },
        then<TResult1 = Array<Record<string, unknown>>, TResult2 = never>(
          onfulfilled?:
            | ((value: Array<Record<string, unknown>>) => TResult1 | PromiseLike<TResult1>)
            | null,
          onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
        ) {
          return Promise.resolve(runFilter()).then(onfulfilled, onrejected);
        },
      };
      return api;
    };

    return qb();
  };

  const db = ((table: string) => makeTable(table)) as unknown as Knex;
  (
    db as unknown as { transaction: (fn: (trx: Knex) => Promise<void>) => Promise<void> }
  ).transaction = async (fn) => fn(db);

  return { db, userUuid, externalUserId, notifications, stateLogs };
}

describe('Part C Phase 2 Integration: Two-Phase Pipeline & Suppressed Notifications API', () => {
  it('skips template rendering when Notification Budget converts LOW event to digest, keeps CRITICAL flowing, and exposes GET /api/v1/analytics/suppressed', async () => {
    const { db, externalUserId, userUuid, notifications } = createInMemoryDbForPhase2();
    const published: QueuedDeliveryMessage[] = [];
    const queuePublisher: QueuePublisher = {
      publishToChannelQueue: async (msg) => {
        published.push(msg);
      },
    };

    const templateEngine = new TemplateEngine();
    const renderSpy = jest.spyOn(templateEngine, 'renderForChannel');
    const budgetService = new NotificationBudgetService(null, 2); // Tight 2-unit daily budget

    const pipeline = new NotificationPipelineEngine(
      db,
      null,
      new EventDeduplicator(null),
      new PreferenceService(db, null),
      templateEngine,
      new DndComplianceService(db, null),
      new FrequencyCapService(null),
      new QuietHoursService(null),
      queuePublisher,
      undefined,
      { budgetService },
    );

    const analyticsService = new AnalyticsService(db, null);
    const authService = new AuthService(null);
    const app = await buildApp({
      db,
      pipeline,
      preferenceService: new PreferenceService(db, null),
      analyticsService,
      authService,
    });

    const user = await pipeline.resolveUserContext(externalUserId);
    const dayTime = new Date('2026-12-05T06:00:00.000Z'); // 11:30 IST (outside quiet hours)

    // 1. Spend 2 units with SIPX-001 (MEDIUM = 2 cost) -> QUALIFIED, renders template & queues
    const sipEv = validateIngestEvent(createTestEvent('SIPX-001', { user_id: externalUserId }));
    const ntf1 = '11111111-1111-4111-8111-000000000001';
    await db('notifications').insert({
      id: ntf1,
      event_type: 'SIPX-001',
      event_id: sipEv.event_id,
      correlation_id: 'corr-1',
      user_id: userUuid,
      channel: 'push',
      priority: 3,
      status: 'CREATED',
      personalisation_data: {},
      max_retries: 3,
      created_at: dayTime,
      updated_at: dayTime,
    });
    await pipeline.processCreatedNotifications({
      notificationIds: [ntf1],
      createdAt: dayTime,
      event: sipEv,
      user,
      channels: ['push'],
      correlationId: 'corr-1',
      now: dayTime,
    });
    expect(renderSpy).toHaveBeenCalledTimes(1);
    expect(published).toHaveLength(1);

    // 2. Budget exhausted (2/2): MKTX-004 (LOW = 1) is converted to digest during Phase 1 Qualification -> renderForChannel NOT called again!
    const lowEv = validateIngestEvent(createTestEvent('MKTX-004', { user_id: externalUserId }));
    const ntf2 = '11111111-1111-4111-8111-000000000002';
    await db('notifications').insert({
      id: ntf2,
      event_type: 'MKTX-004',
      event_id: lowEv.event_id,
      correlation_id: 'corr-2',
      user_id: userUuid,
      channel: 'push',
      priority: 5,
      status: 'CREATED',
      personalisation_data: {},
      max_retries: 2,
      created_at: dayTime,
      updated_at: dayTime,
    });
    const outLow = await pipeline.processCreatedNotifications({
      notificationIds: [ntf2],
      createdAt: dayTime,
      event: lowEv,
      user,
      channels: ['push'],
      correlationId: 'corr-2',
      now: dayTime,
    });
    expect(outLow[0]?.final_status).toBe('QUIET');
    expect(renderSpy).toHaveBeenCalledTimes(1); // Strictly skipped Phase 2 rendering!
    expect(published).toHaveLength(1); // Not pushed to RabbitMQ!

    // 3. CRITICAL RISK-001 still bypasses budget at cost 0 -> renders & queues
    const critEv = validateIngestEvent(createTestEvent('RISK-001', { user_id: externalUserId }));
    const ntf3 = '11111111-1111-4111-8111-000000000003';
    await db('notifications').insert({
      id: ntf3,
      event_type: 'RISK-001',
      event_id: critEv.event_id,
      correlation_id: 'corr-3',
      user_id: userUuid,
      channel: 'push',
      priority: 1,
      status: 'CREATED',
      personalisation_data: {},
      max_retries: 10,
      created_at: dayTime,
      updated_at: dayTime,
    });
    await pipeline.processCreatedNotifications({
      notificationIds: [ntf3],
      createdAt: dayTime,
      event: critEv,
      user,
      channels: ['push'],
      correlationId: 'corr-3',
      now: dayTime,
    });
    expect(renderSpy).toHaveBeenCalledTimes(2);
    expect(published).toHaveLength(2);
    expect(notifications).toHaveLength(3);

    // 4. Verify RBAC + GET /api/v1/analytics/suppressed report
    const unauth = await app.inject({ method: 'GET', url: '/api/v1/analytics/suppressed' });
    expect(unauth.statusCode).toBe(401);

    const { access_token } = authService.issueTokenPair('ops_lead', 'OPERATOR');
    const supRes = await app.inject({
      method: 'GET',
      url: '/api/v1/analytics/suppressed?period=7d',
      headers: { authorization: `Bearer ${access_token}` },
    });
    expect(supRes.statusCode).toBe(200);
    const body = supRes.json();
    expect(body.summary.notified_count).toBe(2);
    expect(body.summary.suppressed_count).toBe(1);
    expect(body.summary.digest_converted_count).toBe(1);
    expect(body.by_event_type['MKTX-004']).toBe(1);
    expect(body.hotspots[0]?.event_type).toBe('MKTX-004');

    await app.close();
  });
});
