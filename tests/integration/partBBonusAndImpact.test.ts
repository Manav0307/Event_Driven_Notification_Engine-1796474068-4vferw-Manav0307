import path from 'path';
import type { Knex } from 'knex';
import {
  AbTestingService,
  evaluateTwoProportionSignificance,
} from '../../src/analytics/abTestingService';
import { AnalyticsService } from '../../src/analytics/analyticsService';
import { BusinessImpactService } from '../../src/analytics/businessImpactService';
import { buildApp } from '../../src/api/app';
import { AuthService } from '../../src/api/middleware/authMiddleware';
import { DndComplianceService } from '../../src/compliance/dnd/dndService';
import { FrequencyCapService } from '../../src/compliance/frequency-cap/frequencyCapService';
import { QuietHoursService } from '../../src/compliance/quiet-hours/quietHoursService';
import { CircuitBreakerManager } from '../../src/delivery/circuit-breaker/circuitBreaker';
import { EventDeduplicator } from '../../src/events/deduplication';
import { buildSamplePayload } from '../../src/events/factory';
import { NotificationPipelineEngine } from '../../src/notifications/engine/enrichmentPipeline';
import { SendTimeOptimiser } from '../../src/notifications/routing/sendTimeOptimiser';
import { AlertingService } from '../../src/observability/alerting';
import { buildLiveMetricsSnapshot } from '../../src/observability/metricsStream';
import { PreferenceService } from '../../src/preferences/preferenceService';
import { TemplateEngine } from '../../src/templates/engine/templateEngine';

function createBonusMockDb() {
  const notifications: Array<Record<string, unknown>> = [];
  for (let i = 0; i < 100; i++) {
    notifications.push({
      id: `v1_${i}`,
      event_type: 'TXNX-001',
      channel: 'push',
      priority: 2,
      status: i < 20 ? 'READ' : 'DELIVERED',
      template_id: 'TXNX-001-v1',
      template_version: 1,
      user_id: `u_${i}`,
      cost_paisa: 0,
      created_at: new Date(),
      delivered_at: new Date(),
      read_at: i < 20 ? new Date() : null,
    });
    notifications.push({
      id: `v2_${i}`,
      event_type: 'TXNX-001',
      channel: 'push',
      priority: 2,
      status: i < 45 ? 'READ' : 'DELIVERED',
      template_id: 'TXNX-001-v2',
      template_version: 2,
      user_id: `u2_${i}`,
      cost_paisa: 0,
      created_at: new Date(),
      delivered_at: new Date(),
      read_at: i < 45 ? new Date() : null,
    });
  }

  const db = (() => ({
    where(condOrCol: Record<string, unknown> | string) {
      const filtered =
        typeof condOrCol === 'object'
          ? notifications.filter((n) => n.event_type === condOrCol.event_type)
          : notifications;
      return {
        where: () => ({
          then: (res: (v: unknown[]) => void) => res(filtered),
        }),
        then: (res: (v: unknown[]) => void) => res(filtered),
      };
    },
    then: (res: (v: unknown[]) => void) => res(notifications),
  })) as unknown as Knex;

  return { db };
}

describe('Part B Phase 2: Business Impact & All 4 Bonus Challenges (+100 pts)', () => {
  it('Business Impact Service replays sample legacy DND & complaint datasets and meets all 7 KPI targets', async () => {
    const { db } = createBonusMockDb();
    const analytics = new AnalyticsService(db, null);
    const dnd = new DndComplianceService(db, null);
    const impactSvc = new BusinessImpactService(db, analytics, dnd);

    const samplesDir = path.resolve(process.cwd(), 'data/simulation/samples');
    const report = await impactSvc.generateReport({
      complaintsCsvPath: path.join(samplesDir, 'user_complaints.csv'),
      legacyDndCsvPath: path.join(samplesDir, 'dnd_violations_legacy.csv'),
    });

    expect(report.legacy_dnd_replay.records_replayed).toBe(200);
    expect(report.legacy_dnd_replay.violations_leaked).toBe(0);
    expect(report.complaint_remediation.total_complaints_analyzed).toBe(200);
    expect(report.complaint_remediation.projected_opt_out_rate_pct).toBeLessThan(8);
    expect(report.cost_optimisation.projected_monthly_sms_inr).toBeLessThan(600_000);
    expect(report.kpi_scorecard.every((k) => k.target_met)).toBe(true);
  });

  it('Bonus 1: computes two-proportion z-test & p-value statistical significance for A/B templates', async () => {
    const sig = evaluateTwoProportionSignificance(
      { delivered: 100, conversions: 20 },
      { delivered: 100, conversions: 45 },
    );
    expect(sig.significant).toBe(true);
    expect(sig.pValue).toBeLessThan(0.05);

    const { db } = createBonusMockDb();
    const abSvc = new AbTestingService(db);
    const report = await abSvc.getAbTestReport('TXNX-001');
    expect(report.statistically_significant).toBe(true);
    expect(report.winner_template_id).toBe('TXNX-001-v2');
  });

  it('Bonus 2 & 4: serves Notification Preview API (without persisting) and Live Metrics Dashboard + A/B & Business Impact endpoints', async () => {
    const { db } = createBonusMockDb();
    const analytics = new AnalyticsService(db, null);
    const abSvc = new AbTestingService(db);
    const dnd = new DndComplianceService(db, null);
    const impactSvc = new BusinessImpactService(db, analytics, dnd);
    const pref = new PreferenceService(db, null);
    const dedup = new EventDeduplicator(null);
    const pipeline = new NotificationPipelineEngine(
      db,
      null,
      dedup,
      pref,
      new TemplateEngine(),
      dnd,
      new FrequencyCapService(null),
      new QuietHoursService(null),
    );
    const auth = new AuthService(null);
    const opToken = auth.issueTokenPair('ops', 'OPERATOR').access_token;

    const app = await buildApp({
      db,
      pipeline,
      preferenceService: pref,
      analyticsService: analytics,
      abTestingService: abSvc,
      businessImpactService: impactSvc,
      authService: auth,
    });

    // Bonus 2: Preview API in Hindi
    const previewRes = await app.inject({
      method: 'POST',
      url: '/api/v1/notifications/preview',
      payload: {
        event_type: 'TXNX-001',
        locale: 'hi',
        full_name: 'Manav',
        channels: ['sms', 'email', 'push'],
        payload: buildSamplePayload('TXNX-001'),
      },
    });
    expect(previewRes.statusCode).toBe(200);
    const previewBody = previewRes.json();
    expect(previewBody.persisted).toBe(false);
    expect(previewBody.previews.sms.within_160_chars).toBe(true);
    expect(previewBody.previews.email.html).toContain('Zetheta Wealth');

    // Bonus 1 endpoint
    const abRes = await app.inject({
      method: 'GET',
      url: '/api/v1/analytics/ab-tests?event_type=TXNX-001',
      headers: { Authorization: `Bearer ${opToken}` },
    });
    expect(abRes.statusCode).toBe(200);
    expect(abRes.json().winner_template_id).toBe('TXNX-001-v2');

    // Business impact endpoint
    const biRes = await app.inject({
      method: 'GET',
      url: '/api/v1/analytics/business-impact',
      headers: { Authorization: `Bearer ${opToken}` },
    });
    expect(biRes.statusCode).toBe(200);
    expect(biRes.json().kpi_scorecard).toHaveLength(7);

    // Bonus 4: Dashboard HTML + live snapshot builder
    const dashRes = await app.inject({ method: 'GET', url: '/dashboard' });
    expect(dashRes.statusCode).toBe(200);
    expect(dashRes.body).toContain('/metrics-stream');

    const snap = await buildLiveMetricsSnapshot({
      analyticsService: analytics,
      circuitBreakers: new CircuitBreakerManager(),
      deduplicator: dedup,
      alerting: new AlertingService(),
    });
    expect(snap.summary.total_sent).toBe(200);

    await app.close();
  });

  it('Bonus 3: SendTimeOptimiser learns user peak engagement hour outside quiet hours and bypasses for CRITICAL', async () => {
    const sto = new SendTimeOptimiser(null);
    // Record 3 opens at 14:xx IST (08:30 UTC)
    const twoPmIst = new Date('2026-12-04T08:45:00.000Z');
    await sto.recordEngagement('u_sto', 'Asia/Kolkata', twoPmIst);
    await sto.recordEngagement('u_sto', 'Asia/Kolkata', twoPmIst);
    await sto.recordEngagement('u_sto', 'Asia/Kolkata', twoPmIst);

    // Also record 5 opens at 23:xx IST (inside quiet hours -> must be ignored)
    const elevenPmIst = new Date('2026-12-04T18:00:00.000Z');
    for (let i = 0; i < 5; i++) {
      await sto.recordEngagement('u_sto', 'Asia/Kolkata', elevenPmIst);
    }

    const lowWin = await sto.computeSendTime({
      userId: 'u_sto',
      priority: 5,
      segment: 'retail',
      timezone: 'Asia/Kolkata',
      quietStart: '21:00',
      quietEnd: '08:00',
      now: new Date('2026-12-04T04:00:00.000Z'), // 09:30 IST
    });
    expect(lowWin.optimal_local_hour).toBe(14);
    expect(lowWin.dispatch_immediately).toBe(false);

    const critWin = await sto.computeSendTime({
      userId: 'u_sto',
      priority: 1,
      segment: 'retail',
      timezone: 'Asia/Kolkata',
      quietStart: '21:00',
      quietEnd: '08:00',
    });
    expect(critWin.dispatch_immediately).toBe(true);
    expect(critWin.reason).toBe('HIGH_OR_CRITICAL_IMMEDIATE');
  });
});
