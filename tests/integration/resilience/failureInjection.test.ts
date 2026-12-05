import type { Knex } from 'knex';
import type Redis from 'ioredis';
import { buildApp } from '../../../src/api/app';
import { AuthService } from '../../../src/api/middleware/authMiddleware';
import { DndComplianceService } from '../../../src/compliance/dnd/dndService';
import { FrequencyCapService } from '../../../src/compliance/frequency-cap/frequencyCapService';
import { QuietHoursService } from '../../../src/compliance/quiet-hours/quietHoursService';
import { CircuitBreakerManager } from '../../../src/delivery/circuit-breaker/circuitBreaker';
import { EventDeduplicator } from '../../../src/events/deduplication';
import { createTestEvent } from '../../../src/events/factory';
import type { EventBusPublisher } from '../../../src/events/kafka/kafkaClient';
import { validateIngestEvent } from '../../../src/events/validators/event.validator';
import { NotificationPipelineEngine } from '../../../src/notifications/engine/enrichmentPipeline';
import { PreferenceService } from '../../../src/preferences/preferenceService';
import { TemplateEngine } from '../../../src/templates/engine/templateEngine';
import { encryptPii } from '../../../src/utils/crypto';
import { TransientError } from '../../../src/utils/errors';

describe('Section B3.2: Operational Resilience Failure-Injection Suite', () => {
  it('1. DB Connection Pool Exhaustion: sheds load gracefully with 503 Retry-After without crashing', async () => {
    const exhaustedDb = (() => ({
      where: () => ({
        orWhere: () => ({
          first: async () => {
            throw new Error('Knex: Timeout acquiring a connection. The pool is probably full.');
          },
        }),
        first: async () => {
          throw new Error('Knex: Timeout acquiring a connection. The pool is probably full.');
        },
      }),
    })) as unknown as Knex;

    const pref = new PreferenceService(exhaustedDb, null);
    const pipeline = new NotificationPipelineEngine(
      exhaustedDb,
      null,
      new EventDeduplicator(null),
      pref,
      new TemplateEngine(),
      new DndComplianceService(exhaustedDb, null),
      new FrequencyCapService(null),
      new QuietHoursService(null),
    );
    const auth = new AuthService(null);
    const token = auth.issueTokenPair('svc', 'SERVICE').access_token;

    const app = await buildApp({
      db: exhaustedDb,
      pipeline,
      preferenceService: pref,
      authService: auth,
      healthProbes: {
        checkDatabase: async () => false,
        checkRedis: async () => true,
      },
    });

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/events',
      headers: { Authorization: `Bearer ${token}` },
      payload: createTestEvent('RISK-001'),
    });

    expect(res.statusCode).toBe(503);
    expect(res.headers['retry-after']).toBe('5');
    expect(res.json().error).toBe('DATABASE_POOL_EXHAUSTED');

    const readyRes = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(readyRes.statusCode).toBe(503);
    expect(readyRes.json().dependencies.postgres).toBe(false);

    await app.close();
  });

  it('2. Redis Unavailability: degrades FrequencyCapService & Deduplicator cleanly without blocking CRITICAL alerts', async () => {
    const deadRedis = {
      get: async () => {
        throw new Error('ECONNREFUSED Redis');
      },
      set: async () => {
        throw new Error('ECONNREFUSED Redis');
      },
      eval: async () => {
        throw new Error('ECONNREFUSED Redis');
      },
      del: async () => {
        throw new Error('ECONNREFUSED Redis');
      },
    } as unknown as Redis;

    const dedup = new EventDeduplicator(deadRedis);
    const dedupRes = await dedup.checkAndMark('dedup:evt:123', 'RISK-001');
    expect(dedupRes.isDuplicate).toBe(false);

    const cap = new FrequencyCapService(deadRedis, { globalDailyMax: 1 });
    const crit = await cap.checkAndConsume({
      userId: 'u1',
      eventType: 'RISK-001',
      channel: 'sms',
      notificationId: 'n1',
    });
    expect(crit.allowed).toBe(true);
    expect(crit.degraded_mode).toBe(true);
    expect(crit.bypassed_reason).toBe('DEGRADED_CRITICAL_BYPASS');

    const low1 = await cap.checkAndConsume({
      userId: 'u1',
      eventType: 'MKTX-003',
      channel: 'push',
      notificationId: 'n2',
    });
    const low2 = await cap.checkAndConsume({
      userId: 'u1',
      eventType: 'MKTX-003',
      channel: 'push',
      notificationId: 'n3',
    });
    expect(low1.allowed).toBe(true);
    expect(low2.allowed).toBe(false);
    expect(low2.degraded_mode).toBe(true);
  });

  it('3. Kafka Broker Failure: surfaces TransientError (503) so producers retry without silent loss', async () => {
    const users = [
      {
        id: '44444444-4444-4444-8444-444444444444',
        external_user_id: 'usr_kafka_test',
        phone_encrypted: encryptPii('+919876543210'),
        phone_hash: 'ph',
        email_encrypted: encryptPii('kafka@zethetawealth.test'),
        email_hash: 'eh',
        full_name: 'Kafka Test',
        preferred_language: 'en',
        timezone: 'Asia/Kolkata',
        segment: 'retail',
        quiet_hours_start: '21:00',
        quiet_hours_end: '08:00',
      },
    ];
    const mockDb = ((table: string) => ({
      where: () => ({
        orWhere: () => ({ first: async () => users[0] }),
        first: async () => users[0],
        then: (r: (v: unknown[]) => void) => r(table === 'users' ? users : []),
      }),
      insert: () => ({
        onConflict: () => ({ ignore: async () => undefined }),
        then: (r: (v: number[]) => void) => r([1]),
      }),
      then: (r: (v: unknown[]) => void) => r(table === 'users' ? users : []),
    })) as unknown as Knex;

    const failingKafka: EventBusPublisher = {
      publishEvent: async () => {
        throw new TransientError('Kafka broker disconnected', 'KAFKA_UNAVAILABLE');
      },
    };

    const pref = new PreferenceService(mockDb, null);
    const pipeline = new NotificationPipelineEngine(
      mockDb,
      null,
      new EventDeduplicator(null),
      pref,
      new TemplateEngine(),
      new DndComplianceService(mockDb, null),
      new FrequencyCapService(null),
      new QuietHoursService(null),
      undefined,
      failingKafka,
    );

    const env = validateIngestEvent(createTestEvent('MKTX-001', { user_id: 'usr_kafka_test' }));
    await expect(pipeline.ingestEvent(env)).rejects.toThrow(TransientError);
  });

  it('4. SMS Provider 500 Errors: trips CircuitBreaker within threshold', () => {
    const breakers = new CircuitBreakerManager({ failureThreshold: 5, windowMs: 60_000 });
    const b = breakers.getBreaker('msg91');
    const now = Date.now();
    for (let i = 0; i < 5; i++) {
      b.recordFailure('HTTP 500 Internal Server Error', now + i * 10);
    }
    expect(b.getState(now + 100)).toBe('OPEN');
    expect(b.canExecute(now + 100)).toBe(false);
  });
});
