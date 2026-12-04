import type { Knex } from 'knex';
import type Redis from 'ioredis';
import { DateTime } from 'luxon';
import { DndComplianceService } from '../../src/compliance/dnd/dndService';
import { FrequencyCapService } from '../../src/compliance/frequency-cap/frequencyCapService';
import {
  isWithinQuietWindow,
  QuietHoursService,
  validateQuietHoursWindow,
} from '../../src/compliance/quiet-hours/quietHoursService';
import { ValidationError } from '../../src/utils/errors';

function createMockDndDb(options: {
  dndRecord?: { is_dnd_registered: boolean; category_1_opted_in: boolean } | null;
  whatsappConsent?: boolean;
}): Knex {
  const mockDb = ((table: string) => {
    if (table === 'dnd_registry') {
      return {
        where: () => ({
          first: async () => options.dndRecord ?? undefined,
        }),
      };
    }
    if (table === 'consent_records') {
      return {
        where: () => ({
          orderBy: () => ({
            first: async () =>
              options.whatsappConsent === undefined
                ? undefined
                : { granted: options.whatsappConsent },
          }),
        }),
        insert: async () => [1],
      };
    }
    return {};
  }) as unknown as Knex;
  return mockDb;
}

describe('Compliance Engine: TRAI DND, Frequency Capping & Quiet Hours', () => {
  describe('TRAI DND & Consent Compliance', () => {
    it('allows TRANSACTIONAL RISK-001 SMS even when user is DND registered', async () => {
      const svc = new DndComplianceService(
        createMockDndDb({ dndRecord: { is_dnd_registered: true, category_1_opted_in: false } }),
        null,
      );
      const res = await svc.evaluate({
        userId: 'u1',
        phoneHash: 'ph1',
        eventType: 'RISK-001',
        channel: 'sms',
      });
      expect(res.allowed).toBe(true);
      expect(res.classification).toBe('TRANSACTIONAL');
      expect(res.dnd_result).toBe('DND_EXEMPT_TRANSACTIONAL');
    });

    it('blocks PROMOTIONAL SIPX-004 SMS when user is DND registered without Category 1 opt-in', async () => {
      const svc = new DndComplianceService(
        createMockDndDb({ dndRecord: { is_dnd_registered: true, category_1_opted_in: false } }),
        null,
      );
      const res = await svc.evaluate({
        userId: 'u1',
        phoneHash: 'ph1',
        eventType: 'SIPX-004',
        channel: 'sms',
      });
      expect(res.allowed).toBe(false);
      expect(res.classification).toBe('PROMOTIONAL');
      expect(res.dnd_result).toBe('DND_REGISTERED_BLOCKED');
    });

    it('allows PROMOTIONAL SMS when DND user opted into Category 1 Financial', async () => {
      const svc = new DndComplianceService(
        createMockDndDb({ dndRecord: { is_dnd_registered: true, category_1_opted_in: true } }),
        null,
      );
      const res = await svc.evaluate({
        userId: 'u1',
        phoneHash: 'ph1',
        eventType: 'MKTX-004',
        channel: 'sms',
      });
      expect(res.allowed).toBe(true);
      expect(res.dnd_result).toBe('CATEGORY_1_OPTED_IN');
    });

    it('allows PROMOTIONAL SMS when user is not in DND registry', async () => {
      const svc = new DndComplianceService(createMockDndDb({ dndRecord: null }), null);
      const res = await svc.evaluate({
        userId: 'u1',
        phoneHash: 'ph2',
        eventType: 'MKTX-004',
        channel: 'sms',
      });
      expect(res.allowed).toBe(true);
      expect(res.dnd_result).toBe('NOT_REGISTERED');
    });

    it('blocks WhatsApp promotional message without explicit WhatsApp opt-in consent', async () => {
      const svc = new DndComplianceService(createMockDndDb({ whatsappConsent: false }), null);
      const res = await svc.evaluate({
        userId: 'u1',
        phoneHash: 'ph1',
        eventType: 'SIPX-001',
        channel: 'whatsapp',
      });
      expect(res.allowed).toBe(false);
      expect(res.dnd_result).toBe('NO_WHATSAPP_CONSENT');
    });

    it('allows WhatsApp message when explicit WhatsApp consent is granted', async () => {
      const svc = new DndComplianceService(createMockDndDb({ whatsappConsent: true }), null);
      const res = await svc.evaluate({
        userId: 'u1',
        phoneHash: 'ph1',
        eventType: 'SIPX-001',
        channel: 'whatsapp',
      });
      expect(res.allowed).toBe(true);
    });

    it('blocks PROMOTIONAL IVR call on DND registered number', async () => {
      const svc = new DndComplianceService(
        createMockDndDb({ dndRecord: { is_dnd_registered: true, category_1_opted_in: false } }),
        null,
      );
      const res = await svc.evaluate({
        userId: 'u1',
        phoneHash: 'ph1',
        eventType: 'MKTX-005',
        channel: 'ivr_call',
      });
      expect(res.allowed).toBe(false);
    });

    it('always allows email regardless of SMS DND status', async () => {
      const svc = new DndComplianceService(
        createMockDndDb({ dndRecord: { is_dnd_registered: true, category_1_opted_in: false } }),
        null,
      );
      const res = await svc.evaluate({
        userId: 'u1',
        phoneHash: 'ph1',
        eventType: 'SIPX-004',
        channel: 'email',
      });
      expect(res.allowed).toBe(true);
    });
  });

  describe('Frequency Capping Engine', () => {
    it('passes correct bypass flags to atomic Redis Lua script for CRITICAL RISK-001', async () => {
      const evalMock = jest.fn().mockResolvedValue([1, 'ok', 0, 2]);
      const mockRedis = { eval: evalMock } as unknown as Redis;
      const capSvc = new FrequencyCapService(mockRedis);

      const res = await capSvc.checkAndConsume({
        userId: 'u1',
        eventType: 'RISK-001',
        channel: 'sms',
        notificationId: 'n1',
      });

      expect(res.allowed).toBe(true);
      expect(res.bypassed_reason).toBe('CRITICAL_EVENT');
      expect(evalMock).toHaveBeenCalledTimes(1);
      // ARGV[7..10] bypass flags should all be '1'
      const args = evalMock.mock.calls[0];
      expect(args.slice(-4)).toEqual(['1', '1', '1', '1']);
    });

    it('bypasses global & channel caps for SEBI-mandated HIGH TXNX-001', async () => {
      const evalMock = jest.fn().mockResolvedValue([1, 'ok', 0, 1]);
      const mockRedis = { eval: evalMock } as unknown as Redis;
      const capSvc = new FrequencyCapService(mockRedis);

      const res = await capSvc.checkAndConsume({
        userId: 'u1',
        eventType: 'TXNX-001',
        channel: 'sms',
        notificationId: 'n2',
      });

      expect(res.allowed).toBe(true);
      expect(res.bypassed_reason).toBe('REGULATORY_MANDATE');
    });

    it('enforces global daily cap when Lua script rejects', async () => {
      const evalMock = jest.fn().mockResolvedValue([0, 'global_daily', 3600, 12]);
      const mockRedis = { eval: evalMock } as unknown as Redis;
      const capSvc = new FrequencyCapService(mockRedis);

      const res = await capSvc.checkAndConsume({
        userId: 'u1',
        eventType: 'MKTX-003',
        channel: 'push',
        notificationId: 'n3',
      });

      expect(res.allowed).toBe(false);
      expect(res.capped_by).toBe('global_daily');
      expect(res.retry_after_seconds).toBe(3600);
    });

    it('enforces per-channel daily cap when Lua script rejects', async () => {
      const evalMock = jest.fn().mockResolvedValue([0, 'channel_daily', 3600, 5]);
      const mockRedis = { eval: evalMock } as unknown as Redis;
      const capSvc = new FrequencyCapService(mockRedis);

      const res = await capSvc.checkAndConsume({
        userId: 'u1',
        eventType: 'MKTX-004',
        channel: 'email',
        notificationId: 'n4',
      });

      expect(res.allowed).toBe(false);
      expect(res.capped_by).toBe('channel_daily');
    });

    it('enforces per-category hourly cap when Lua script rejects', async () => {
      const evalMock = jest.fn().mockResolvedValue([0, 'category_hourly', 900, 4]);
      const mockRedis = { eval: evalMock } as unknown as Redis;
      const capSvc = new FrequencyCapService(mockRedis);

      const res = await capSvc.checkAndConsume({
        userId: 'u1',
        eventType: 'MKTX-005',
        channel: 'in_app',
        notificationId: 'n5',
      });

      expect(res.allowed).toBe(false);
      expect(res.capped_by).toBe('category_hourly');
    });

    it('enforces same-type cooldown cap and sets weekly digest suggestion when > 8/day', async () => {
      const evalMock = jest.fn().mockResolvedValue([0, 'event_cooldown', 720, 70]);
      const mockRedis = { eval: evalMock } as unknown as Redis;
      const capSvc = new FrequencyCapService(mockRedis);

      const res = await capSvc.checkAndConsume({
        userId: 'u1',
        eventType: 'SIPX-004',
        channel: 'email',
        notificationId: 'n6',
      });

      expect(res.allowed).toBe(false);
      expect(res.capped_by).toBe('event_cooldown');
      expect(res.suggest_weekly_digest).toBe(true);
    });

    it('uses degraded in-memory fallback when Redis is unavailable', async () => {
      const failingRedis = {
        eval: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
      } as unknown as Redis;
      const capSvc = new FrequencyCapService(failingRedis, { globalDailyMax: 2 });
      const now = Date.now();

      const r1 = await capSvc.checkAndConsume({
        userId: 'u_fb',
        eventType: 'MKTX-003',
        channel: 'push',
        notificationId: 'a1',
        nowMs: now,
      });
      const r2 = await capSvc.checkAndConsume({
        userId: 'u_fb',
        eventType: 'MKTX-004',
        channel: 'push',
        notificationId: 'a2',
        nowMs: now + 100,
      });
      const r3 = await capSvc.checkAndConsume({
        userId: 'u_fb',
        eventType: 'MKTX-005',
        channel: 'push',
        notificationId: 'a3',
        nowMs: now + 200,
      });
      const rCritical = await capSvc.checkAndConsume({
        userId: 'u_fb',
        eventType: 'RISK-001',
        channel: 'sms',
        notificationId: 'a4',
        nowMs: now + 300,
      });

      expect(r1.allowed).toBe(true);
      expect(r1.degraded_mode).toBe(true);
      expect(r2.allowed).toBe(true);
      expect(r3.allowed).toBe(false);
      expect(r3.capped_by).toBe('global_daily');
      expect(rCritical.allowed).toBe(true);
      expect(rCritical.bypassed_reason).toBe('DEGRADED_CRITICAL_BYPASS');
    });
  });

  describe('Quiet Hours Enforcement', () => {
    it('detects overnight quiet window (21:00 - 08:00 Asia/Kolkata)', () => {
      const lateNight = DateTime.fromISO('2026-12-04T23:30:00', { zone: 'Asia/Kolkata' });
      const morning = DateTime.fromISO('2026-12-04T09:15:00', { zone: 'Asia/Kolkata' });
      const earlyMorning = DateTime.fromISO('2026-12-04T06:45:00', { zone: 'Asia/Kolkata' });

      expect(isWithinQuietWindow(lateNight, '21:00', '08:00').active).toBe(true);
      expect(isWithinQuietWindow(earlyMorning, '21:00', '08:00').active).toBe(true);
      expect(isWithinQuietWindow(morning, '21:00', '08:00').active).toBe(false);
    });

    it('rejects quiet hours windows shorter than 6 hours', () => {
      expect(() => validateQuietHoursWindow('23:00', '03:00')).toThrow(ValidationError);
      expect(() => validateQuietHoursWindow('22:00', '06:00')).not.toThrow();
    });

    it('bypasses quiet hours for CRITICAL priority=1 events', async () => {
      const qh = new QuietHoursService(null);
      const nightUtc = DateTime.fromISO('2026-12-04T23:30:00', { zone: 'Asia/Kolkata' })
        .toUTC()
        .toJSDate();

      const res = await qh.evaluateAndQueue({
        userId: 'u1',
        notificationId: 'n1',
        priority: 1,
        timezone: 'Asia/Kolkata',
        quietStart: '21:00',
        quietEnd: '08:00',
        now: nightUtc,
      });
      expect(res.in_quiet_hours).toBe(false);
      expect(res.bypassed).toBe(true);
      expect(res.bypass_reason).toBe('CRITICAL_EVENT_BYPASS');
    });

    it('queues non-critical notification during quiet hours and triggers morning digest when count > 5', async () => {
      const mockRedis = {
        zadd: jest.fn().mockResolvedValue(1),
        expire: jest.fn().mockResolvedValue(1),
        zcard: jest.fn().mockResolvedValue(6),
      } as unknown as Redis;
      const qh = new QuietHoursService(mockRedis);
      const nightUtc = DateTime.fromISO('2026-12-04T22:15:00', { zone: 'Asia/Kolkata' })
        .toUTC()
        .toJSDate();

      const res = await qh.evaluateAndQueue({
        userId: 'u1',
        notificationId: 'n99',
        priority: 5,
        timezone: 'Asia/Kolkata',
        quietStart: '21:00',
        quietEnd: '08:00',
        now: nightUtc,
      });

      expect(res.in_quiet_hours).toBe(true);
      expect(res.queued_count).toBe(6);
      expect(res.aggregate_morning_digest).toBe(true);
      expect(res.release_at_iso).toBeTruthy();
    });

    it('allows non-critical notification outside quiet hours', async () => {
      const qh = new QuietHoursService(null);
      const afternoonUtc = DateTime.fromISO('2026-12-04T14:00:00', { zone: 'Asia/Kolkata' })
        .toUTC()
        .toJSDate();

      const res = await qh.evaluateAndQueue({
        userId: 'u1',
        notificationId: 'n100',
        priority: 3,
        timezone: 'Asia/Kolkata',
        quietStart: '21:00',
        quietEnd: '08:00',
        now: afternoonUtc,
      });
      expect(res.in_quiet_hours).toBe(false);
      expect(res.bypassed).toBe(false);
    });
  });
});
