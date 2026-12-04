import type { Knex } from 'knex';
import type Redis from 'ioredis';
import { buildApp } from '../../src/api/app';
import { DndComplianceService } from '../../src/compliance/dnd/dndService';
import { FrequencyCapService } from '../../src/compliance/frequency-cap/frequencyCapService';
import { QuietHoursService } from '../../src/compliance/quiet-hours/quietHoursService';
import { EventDeduplicator } from '../../src/events/deduplication';
import { createTestEvent } from '../../src/events/factory';
import { NotificationPipelineEngine } from '../../src/notifications/engine/enrichmentPipeline';
import type { QueuedDeliveryMessage, QueuePublisher } from '../../src/notifications/routing/rabbitmqPublisher';
import { PreferenceService } from '../../src/preferences/preferenceService';
import { TemplateEngine } from '../../src/templates/engine/templateEngine';
import { encryptPii, hashPiiForLookup } from '../../src/utils/crypto';

/**
 * Lightweight in-memory Knex mock supporting Phase 1 integration flows
 * without requiring live PostgreSQL inside the CI/sandbox environment.
 */
function createInMemoryDb() {
  const userUuid = '11111111-1111-4111-8111-111111111111';
  const externalUserId = 'usr_a1b2c3d4-e5f6-7890-abcd-ef1234567890';
  const phone = '+919876541234';
  const email = 'manav@wealthbridge.test';

  const users: Array<Record<string, unknown>> = [
    {
      id: userUuid,
      external_user_id: externalUserId,
      phone_encrypted: encryptPii(phone),
      phone_hash: hashPiiForLookup(phone),
      email_encrypted: encryptPii(email),
      email_hash: hashPiiForLookup(email),
      full_name: 'Manav Motiramani',
      preferred_language: 'hi',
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

  const matches = (row: Record<string, unknown>, cond: Record<string, unknown>): boolean =>
    Object.entries(cond).every(([k, v]) => {
      const rv = row[k];
      if (rv instanceof Date && v instanceof Date) {
        return rv.getTime() === v.getTime();
      }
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
            : preferences;

    const queryBuilder = (filters: Array<Record<string, unknown>> = []) => {
      const applyFilters = () =>
        store.filter((row) =>
          filters.length === 0 ? true : filters.some((f) => matches(row, f)),
        );

      return {
        where(cond: Record<string, unknown>) {
          return queryBuilder([...filters, cond]);
        },
        orWhere(cond: Record<string, unknown>) {
          return queryBuilder([...filters, cond]);
        },
        orderBy() {
          return applyFilters();
        },
        async first() {
          return applyFilters()[0];
        },
        async update(updates: Record<string, unknown>) {
          const matched = store.filter((row) =>
            filters.every((f) => matches(row, f)),
          );
          for (const row of matched) {
            Object.assign(row, updates);
          }
          return matched.length;
        },
        insert(data: Record<string, unknown> | Array<Record<string, unknown>>) {
          const rows = Array.isArray(data) ? data : [data];
          const exec = () => {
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
                ignore: async () => exec(),
                merge: async () => exec(),
              };
            },
            then(resolve: (val: number[]) => void) {
              exec();
              resolve([rows.length]);
            },
          };
        },
        then(resolve: (val: Array<Record<string, unknown>>) => void) {
          resolve(applyFilters());
        },
      };
    };

    return queryBuilder();
  };

  const db = ((tableName: string) => makeTable(tableName)) as unknown as Knex;
  (db as unknown as { transaction: (fn: (trx: Knex) => Promise<void>) => Promise<void> }).transaction =
    async (fn) => {
      await fn(db);
    };

  return { db, notifications, stateLogs, preferences, externalUserId };
}

function createInMemoryRedis(): Redis {
  const kv = new Map<string, string>();
  return {
    get: async (k: string) => kv.get(k) ?? null,
    set: async (k: string, v: string, ...args: unknown[]) => {
      if (args.includes('NX') && kv.has(k)) {
        return null;
      }
      kv.set(k, v);
      return 'OK';
    },
    del: async (...keys: string[]) => {
      let count = 0;
      for (const k of keys) {
        if (kv.delete(k)) count++;
      }
      return count;
    },
    hincrby: async () => 1,
    eval: async () => [1, 'ok', 0, 1],
    zadd: async () => 1,
    expire: async () => 1,
    zcard: async () => 1,
  } as unknown as Redis;
}

describe('Phase 1 API & Pipeline Integration Tests', () => {
  it('processes POST /api/v1/events -> enrichment -> template -> compliance -> QUEUED and exposes GET /api/v1/notifications/:id', async () => {
    const { db, notifications, stateLogs, externalUserId } = createInMemoryDb();
    const redis = createInMemoryRedis();
    const publishedQueueMsgs: QueuedDeliveryMessage[] = [];
    const mockQueuePublisher: QueuePublisher = {
      publishToChannelQueue: async (msg) => {
        publishedQueueMsgs.push(msg);
      },
    };

    const preferenceService = new PreferenceService(db, redis);
    const pipeline = new NotificationPipelineEngine(
      db,
      redis,
      new EventDeduplicator(redis),
      preferenceService,
      new TemplateEngine(),
      new DndComplianceService(db, redis),
      new FrequencyCapService(redis),
      new QuietHoursService(redis),
      mockQueuePublisher,
    );

    const app = await buildApp({ db, pipeline, preferenceService });

    const eventPayload = createTestEvent('RISK-001', {
      user_id: externalUserId,
      idempotency_key: 'idem-risk-001-test',
    });

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/events',
      payload: eventPayload,
    });

    expect(res.statusCode).toBe(202);
    const body = res.json();
    expect(body.status).toBe('CREATED');
    expect(body.channels_targeted).toEqual(expect.arrayContaining(['sms', 'push']));
    expect(notifications.length).toBeGreaterThanOrEqual(2);
    expect(publishedQueueMsgs.length).toBe(notifications.length);
    expect(notifications[0]?.status).toBe('QUEUED');

    // Duplicate event with same idempotency_key should be rejected (409 Conflict)
    const dupRes = await app.inject({
      method: 'POST',
      url: '/api/v1/events',
      payload: eventPayload,
    });
    expect(dupRes.statusCode).toBe(409);

    // Fetch Notification Status & State History
    const statusRes = await app.inject({
      method: 'GET',
      url: `/api/v1/notifications/${body.notification_id}`,
    });
    expect(statusRes.statusCode).toBe(200);
    const statusBody = statusRes.json();
    expect(statusBody.status).toBe('QUEUED');
    expect(statusBody.state_history.map((s: { status: string }) => s.status)).toEqual([
      'CREATED',
      'ENRICHED',
      'ROUTED',
      'QUEUED',
    ]);
    expect(statusBody.compliance.classification).toBe('TRANSACTIONAL');
    expect(statusBody.compliance.regulatory_override).toBe(true);
    expect(stateLogs.length).toBeGreaterThanOrEqual(8);

    await app.close();
  });

  it('returns 422 VALIDATION_FAILED with field details on invalid event payload', async () => {
    const { db } = createInMemoryDb();
    const redis = createInMemoryRedis();
    const preferenceService = new PreferenceService(db, redis);
    const pipeline = new NotificationPipelineEngine(
      db,
      redis,
      new EventDeduplicator(redis),
      preferenceService,
      new TemplateEngine(),
      new DndComplianceService(db, redis),
      new FrequencyCapService(redis),
      new QuietHoursService(redis),
    );
    const app = await buildApp({ db, pipeline, preferenceService });

    const badEvent = createTestEvent('RISK-001');
    badEvent.payload.shortfall_amount = -10;

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/events',
      payload: badEvent,
    });

    expect(res.statusCode).toBe(422);
    const body = res.json();
    expect(body.error).toBe('VALIDATION_FAILED');
    expect(body.details[0].field).toBe('payload.shortfall_amount');

    await app.close();
  });

  it('supports GET and PUT /api/v1/users/:userId/preferences with regulatory warnings and cache invalidation', async () => {
    const { db, externalUserId } = createInMemoryDb();
    const redis = createInMemoryRedis();
    const preferenceService = new PreferenceService(db, redis);
    const pipeline = new NotificationPipelineEngine(
      db,
      redis,
      new EventDeduplicator(redis),
      preferenceService,
      new TemplateEngine(),
      new DndComplianceService(db, redis),
      new FrequencyCapService(redis),
      new QuietHoursService(redis),
    );
    const app = await buildApp({ db, pipeline, preferenceService });

    const getRes = await app.inject({
      method: 'GET',
      url: `/api/v1/users/${externalUserId}/preferences`,
    });
    expect(getRes.statusCode).toBe(200);
    const getBody = getRes.json();
    expect(getBody.user_id).toBe(externalUserId);
    expect(getBody.global_preferences.language).toBe('hi');
    expect(getBody.regulatory_overrides.length).toBeGreaterThan(0);

    const putRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/users/${externalUserId}/preferences`,
      payload: {
        category: 'MKTX',
        channels: { sms: false, email: false, push: true, whatsapp: false, in_app: true },
        digest_mode: 'daily',
      },
    });
    expect(putRes.statusCode).toBe(200);
    const putBody = putRes.json();
    expect(putBody.status).toBe('updated');
    expect(putBody.cache_invalidated).toBe(true);
    expect(putBody.warnings.length).toBeGreaterThan(0);

    await app.close();
  });
});
