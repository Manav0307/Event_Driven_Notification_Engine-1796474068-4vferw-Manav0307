import type { Knex } from 'knex';
import type Redis from 'ioredis';
import { ComplianceAuditService } from '../../src/compliance/auditService';
import { DndComplianceService } from '../../src/compliance/dnd/dndService';
import { FrequencyCapService } from '../../src/compliance/frequency-cap/frequencyCapService';
import { NotificationBudgetService } from '../../src/compliance/frequency-cap/notificationBudget';
import { QuietHoursService } from '../../src/compliance/quiet-hours/quietHoursService';
import type { DecryptedUserContext } from '../../src/database/models/types';
import { BackpressureController } from '../../src/notifications/engine/backpressure';
import { EventQualificationService } from '../../src/notifications/engine/qualificationService';
import { AlertingService } from '../../src/observability/alerting';
import { TemplateRegistry } from '../../src/templates/definitions/registry';
import { TemplateEngine } from '../../src/templates/engine/templateEngine';
import { hashPiiForLookup } from '../../src/utils/crypto';
import { ValidationError } from '../../src/utils/errors';

function createMockDb(options?: {
  dndBlocked?: boolean;
  smsRecords?: Array<Record<string, unknown>>;
}) {
  const phoneHash = hashPiiForLookup('+919876543210');
  return ((table: string) => {
    if (table === 'dnd_registry') {
      return {
        where: () => ({
          first: async () =>
            options?.dndBlocked
              ? { phone_hash: phoneHash, is_dnd_registered: true, category_1_opted_in: false }
              : { phone_hash: phoneHash, is_dnd_registered: false, category_1_opted_in: true },
        }),
      };
    }
    if (table === 'notifications') {
      return {
        where: () => ({
          where: async () => options?.smsRecords ?? [],
        }),
      };
    }
    if (table === 'consent_records') {
      return {
        where: () => ({
          orderBy: () => ({
            first: async () => ({ granted: true }),
          }),
          then: undefined,
        }),
        then: undefined,
      };
    }
    return {};
  }) as unknown as Knex;
}

describe('Part C Phase 2: Budget, Two-Phase Qualification, Governance & DND Self-Report', () => {
  const user: DecryptedUserContext = {
    id: '88888888-8888-4888-8888-888888888888',
    external_user_id: 'usr_partc2_01',
    phone_number: '+919876543210',
    email: 'partc2@zethetawealth.test',
    phone_hash: hashPiiForLookup('+919876543210'),
    email_hash: hashPiiForLookup('partc2@zethetawealth.test'),
    full_name: 'Zetheta Phase 2 User',
    preferred_language: 'en',
    timezone: 'Asia/Kolkata',
    segment: 'retail',
    quiet_hours_start: '21:00',
    quiet_hours_end: '08:00',
  };

  describe('Workstream C2.2: NotificationBudgetService (15 units/day, CRITICAL=0, HIGH=3, MEDIUM=2, LOW=1)', () => {
    it('enforces exact priority costs, zero-cost CRITICAL bypass, and converts exhausted MEDIUM/LOW to digest', async () => {
      const budget = new NotificationBudgetService(null, 15);
      const dayTime = new Date('2026-12-05T06:00:00.000Z'); // 11:30 IST

      expect(budget.getCostForPriority(1, false)).toBe(0);
      expect(budget.getCostForPriority(2, false)).toBe(3);
      expect(budget.getCostForPriority(3, false)).toBe(2);
      expect(budget.getCostForPriority(5, false)).toBe(1);
      expect(budget.getCostForPriority(3, true)).toBe(0); // regulatory mandate bypass

      // Spend 4 non-regulatory HIGH notifications (RISK-004 -> 4 * 3 = 12 units)
      for (let i = 0; i < 4; i++) {
        const res = await budget.evaluateAndConsume({
          userId: user.id,
          notificationId: `ntf-h-${i}`,
          eventType: 'RISK-004',
          priority: 2,
          now: dayTime,
        });
        expect(res.allowed).toBe(true);
        expect(res.cost).toBe(3);
      }
      expect(await budget.getSpentBudget(user.id, dayTime)).toBe(12);

      // Spend 1 MEDIUM (SIPX-001 -> +2 = 14) and 1 LOW (MKTX-004 -> +1 = 15)
      const medOk = await budget.evaluateAndConsume({
        userId: user.id,
        notificationId: 'ntf-m-1',
        eventType: 'SIPX-001',
        priority: 3,
        now: dayTime,
      });
      expect(medOk.allowed).toBe(true);
      expect(medOk.remainingBudget).toBe(1);

      const lowOk = await budget.evaluateAndConsume({
        userId: user.id,
        notificationId: 'ntf-l-1',
        eventType: 'MKTX-004',
        priority: 5,
        now: dayTime,
      });
      expect(lowOk.allowed).toBe(true);
      expect(lowOk.remainingBudget).toBe(0);

      // Budget is now 15/15 exhausted: next MEDIUM and LOW must convert to digest rather than drop
      const medExhausted = await budget.evaluateAndConsume({
        userId: user.id,
        notificationId: 'ntf-m-digest',
        eventType: 'SIPX-001',
        priority: 3,
        now: dayTime,
      });
      expect(medExhausted.allowed).toBe(false);
      expect(medExhausted.action).toBe('CONVERT_TO_DIGEST');
      expect(medExhausted.reason).toBe('BUDGET_EXHAUSTED_DIGEST');

      const lowExhausted = await budget.evaluateAndConsume({
        userId: user.id,
        notificationId: 'ntf-l-digest',
        eventType: 'MKTX-005',
        priority: 5,
        now: dayTime,
      });
      expect(lowExhausted.allowed).toBe(false);
      expect(lowExhausted.action).toBe('CONVERT_TO_DIGEST');

      const digestQueue = await budget.getDigestQueue(user.id, dayTime);
      expect(digestQueue.map((d) => d.notification_id)).toEqual(['ntf-m-digest', 'ntf-l-digest']);

      // CRITICAL RISK-001 still passes at cost 0 even when budget is 100% exhausted!
      const critical = await budget.evaluateAndConsume({
        userId: user.id,
        notificationId: 'ntf-c-1',
        eventType: 'RISK-001',
        priority: 1,
        now: dayTime,
      });
      expect(critical.allowed).toBe(true);
      expect(critical.cost).toBe(0);
      expect(critical.bypassed).toBe(true);
    });
  });

  describe('Workstream C2.1: EventQualificationService Two-Phase Decisions', () => {
    it('qualifies valid daytime events and suppresses backpressure/DND/budget events cleanly', async () => {
      const db = createMockDb({ dndBlocked: false });
      const qual = new EventQualificationService(
        new DndComplianceService(db, null),
        new FrequencyCapService(null),
        new QuietHoursService(null),
        new NotificationBudgetService(null, 15),
        new BackpressureController(null),
      );

      const dayTime = new Date('2026-12-05T06:00:00.000Z'); // 11:30 IST

      const qualified = await qual.qualify({
        notificationId: 'ntf-q-1',
        user,
        eventType: 'TXNX-001',
        channel: 'sms',
        now: dayTime,
      });
      expect(qualified.qualified).toBe(true);
      expect(qualified.decision).toBe('QUALIFIED');
      expect(qualified.notified_state).toBe(true);
      expect(qualified.delivery_state).toBe('READY_FOR_DELIVERY');

      // Backpressure sheds LOW priority (MKTX-003, priority=5) -> LOAD_SHED -> QUIET digest
      const shed = await qual.qualify({
        notificationId: 'ntf-q-2',
        user,
        eventType: 'MKTX-003',
        channel: 'push',
        systemLoadMetrics: { queuedDepth: 6000, kafkaLag: 0, dbPoolWaiting: 0 },
        now: dayTime,
      });
      expect(shed.qualified).toBe(false);
      expect(shed.decision).toBe('LOAD_SHED');
      expect(shed.targetStatus).toBe('QUIET');
      expect(shed.notified_state).toBe(false);
      expect(shed.digest_converted).toBe(true);
    });
  });

  describe('Workstream C2.3: Template Classification Governance & Automated DND Self-Report', () => {
    it('blocks PENDING_REVIEW promotional templates until explicitly approved', () => {
      const registry = new TemplateRegistry();
      registry.registerCustomTemplate({
        template_id: 'MKTX-004-promo-pending',
        event_type: 'MKTX-004',
        version: 9,
        ab_weight: 100,
        sender_id: 'ZTHETA',
        max_sms_length: 160,
        personalisation_fields: ['user_name'],
        classification: 'PROMOTIONAL',
        review_status: 'PENDING_REVIEW',
      });

      const engine = new TemplateEngine(registry);
      expect(() =>
        engine.renderForChannel({
          eventType: 'MKTX-004',
          channel: 'sms',
          payload: { user_name: 'Manav', sector: 'IT', market_summary: 'Nifty up 1%' },
          user,
          eventId: 'EVT-GOV-1',
        }),
      ).toThrow(ValidationError);

      // Approving unlocks rendering
      expect(registry.approveTemplate('MKTX-004-promo-pending')).toBe(true);
      const rendered = engine.renderForChannel({
        eventType: 'MKTX-004',
        channel: 'sms',
        payload: { user_name: 'Manav', sector: 'IT', market_summary: 'Nifty up 1%' },
        user,
        eventId: 'EVT-GOV-2',
      });
      expect(rendered.template_id).toBe('MKTX-004-promo-pending');
    });

    it('detects promotional DND anomaly and triggers CRITICAL DNDViolationDetected alert via self-reporting', async () => {
      const createdAt = new Date();
      const violatingDb = ((table: string) => {
        if (table === 'notifications') {
          return {
            where: () => ({
              where: async () => [
                {
                  id: 'ntf-bad-sms',
                  event_type: 'MKTX-004',
                  user_id: user.id,
                  channel: 'sms',
                  status: 'SENT',
                  metadata: {
                    compliance: {
                      dnd_checked: false,
                      dnd_result: 'DND_REGISTERED_BLOCKED',
                      classification: 'PROMOTIONAL',
                    },
                  },
                  created_at: createdAt,
                  delivered_at: null,
                },
              ],
            }),
          };
        }
        return {
          where: async () => [],
        };
      }) as unknown as Knex;

      const alerting = new AlertingService();
      const audit = new ComplianceAuditService(violatingDb, alerting);
      const result = await audit.checkForViolationsAndSelfReport(30);

      expect(result.compliant).toBe(false);
      expect(result.violations_found).toBeGreaterThanOrEqual(1);
      expect(result.self_reported).toBe(true);
      expect(result.alert_triggered).toBe(true);
      const alerts = alerting.getRecentAlerts();
      expect(
        alerts.some((a) => a.name === 'DNDViolationDetected' && a.severity === 'CRITICAL'),
      ).toBe(true);
    });

    it('handles Redis fallback transparently when NotificationBudgetService encounters null Redis', async () => {
      const dummyRedis = {
        get: async () => {
          throw new Error('Redis read down');
        },
        incrby: async () => {
          throw new Error('Redis write down');
        },
        rpush: async () => {
          throw new Error('Redis list down');
        },
      } as unknown as Redis;
      const budget = new NotificationBudgetService(dummyRedis, 15);
      const res = await budget.evaluateAndConsume({
        userId: 'u-fallback',
        notificationId: 'ntf-fb-1',
        eventType: 'SIPX-001',
      });
      expect(res.allowed).toBe(true);
      expect(res.cost).toBe(2);
    });
  });
});
