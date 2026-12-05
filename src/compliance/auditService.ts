import type { Knex } from 'knex';
import type { ConsentRecord, NotificationRecord } from '../database/models/types';
import type { AlertingService } from '../observability/alerting';

export interface SmsAuditRow {
  notification_id: string;
  event_type: string;
  user_id: string;
  status: string;
  dnd_checked: boolean;
  dnd_check_timestamp: string | null;
  dnd_result: string;
  classification: string;
  consent_granted: boolean | null;
  consent_timestamp: string | null;
  created_at: string;
  delivered_at: string | null;
  latency_ms: number | null;
  within_sebi_10s_sla: boolean | null;
}

export interface ComplianceAuditReport {
  generated_at: string;
  window_days: number;
  summary: {
    total_sms_notifications: number;
    dnd_checked_count: number;
    promotional_violations: number;
    critical_margin_calls_total: number;
    critical_margin_calls_within_sla: number;
  };
  records: SmsAuditRow[];
}

export interface DndSelfReportResult {
  compliant: boolean;
  violations_found: number;
  self_reported: boolean;
  alert_triggered: boolean;
  checked_at: string;
}

export class ComplianceAuditService {
  constructor(
    private readonly db: Knex,
    private readonly alerting?: AlertingService,
  ) {}

  public async generateAuditReport(days = 90): Promise<ComplianceAuditReport> {
    const cutoff = new Date(Date.now() - days * 86400_000);
    const smsRows = await this.db<NotificationRecord>('notifications')
      .where({ channel: 'sms' })
      .where('created_at', '>=', cutoff);

    const consentRows = await this.db<ConsentRecord>('consent_records').where('channel', 'sms');
    const latestConsentByUser = new Map<string, ConsentRecord>();
    for (const c of consentRows) {
      const existing = latestConsentByUser.get(c.user_id);
      if (!existing || new Date(c.created_at).getTime() > new Date(existing.created_at).getTime()) {
        latestConsentByUser.set(c.user_id, c);
      }
    }

    let dndCheckedCount = 0;
    let promotionalViolations = 0;
    let criticalTotal = 0;
    let criticalWithinSla = 0;

    const records: SmsAuditRow[] = smsRows.map((n) => {
      const compliance = (n.metadata?.compliance as Record<string, unknown>) ?? {};
      const dndChecked = Boolean(compliance.dnd_checked);
      if (dndChecked) dndCheckedCount++;

      const dndResult = String(compliance.dnd_result ?? 'NOT_CHECKED');
      const classification = String(compliance.classification ?? 'TRANSACTIONAL');
      const consent = latestConsentByUser.get(n.user_id);

      if (
        classification === 'PROMOTIONAL' &&
        n.status !== 'DND' &&
        dndResult === 'DND_REGISTERED_BLOCKED'
      ) {
        promotionalViolations++;
      }

      const latencyMs = n.delivered_at
        ? Math.max(0, new Date(n.delivered_at).getTime() - new Date(n.created_at).getTime())
        : null;
      const isCriticalMargin =
        n.event_type === 'RISK-001' || n.event_type === 'RISK-002' || n.event_type === 'RISK-003';
      const withinSla = isCriticalMargin && latencyMs !== null ? latencyMs <= 10_000 : null;

      if (isCriticalMargin) {
        criticalTotal++;
        if (withinSla) criticalWithinSla++;
      }

      return {
        notification_id: `ntf_${n.id}`,
        event_type: n.event_type,
        user_id: n.user_id,
        status: n.status,
        dnd_checked: dndChecked,
        dnd_check_timestamp: (compliance.dnd_check_timestamp as string) ?? null,
        dnd_result: dndResult,
        classification,
        consent_granted: consent ? consent.granted : null,
        consent_timestamp: consent ? new Date(consent.created_at).toISOString() : null,
        created_at: new Date(n.created_at).toISOString(),
        delivered_at: n.delivered_at ? new Date(n.delivered_at).toISOString() : null,
        latency_ms: latencyMs,
        within_sebi_10s_sla: withinSla,
      };
    });

    return {
      generated_at: new Date().toISOString(),
      window_days: days,
      summary: {
        total_sms_notifications: records.length,
        dnd_checked_count: dndCheckedCount,
        promotional_violations: promotionalViolations,
        critical_margin_calls_total: criticalTotal,
        critical_margin_calls_within_sla: criticalWithinSla,
      },
      records,
    };
  }

  public formatAuditCsv(report: ComplianceAuditReport): string {
    const header = [
      'notification_id',
      'event_type',
      'user_id',
      'status',
      'dnd_checked',
      'dnd_check_timestamp',
      'dnd_result',
      'classification',
      'consent_granted',
      'consent_timestamp',
      'created_at',
      'delivered_at',
      'latency_ms',
      'within_sebi_10s_sla',
    ].join(',');
    const lines = report.records.map((r) =>
      [
        r.notification_id,
        r.event_type,
        r.user_id,
        r.status,
        r.dnd_checked,
        r.dnd_check_timestamp ?? '',
        r.dnd_result,
        r.classification,
        r.consent_granted ?? '',
        r.consent_timestamp ?? '',
        r.created_at,
        r.delivered_at ?? '',
        r.latency_ms ?? '',
        r.within_sebi_10s_sla ?? '',
      ].join(','),
    );
    return [header, ...lines].join('\n');
  }

  /**
   * Automated TRAI DND Self-Check & Violation Self-Reporting (Section C3.3):
   * Triggers a CRITICAL DNDViolationDetected alert immediately if any anomaly is detected.
   */
  public async checkForViolationsAndSelfReport(days = 90): Promise<DndSelfReportResult> {
    const report = await this.generateAuditReport(days);
    const uncheckedSentCount = report.records.filter(
      (r) =>
        r.classification === 'PROMOTIONAL' &&
        (r.status === 'SENT' || r.status === 'DELIVERED' || r.status === 'READ') &&
        !r.dnd_checked,
    ).length;

    const violationsFound = report.summary.promotional_violations + uncheckedSentCount;
    const checkedAt = new Date().toISOString();

    if (violationsFound > 0) {
      if (this.alerting) {
        await this.alerting.triggerAlert(
          'DNDViolationDetected',
          'CRITICAL',
          'Promotional SMS DND compliance anomaly detected during automated self-check',
          {
            violations_found: violationsFound,
            promotional_violations: report.summary.promotional_violations,
            unchecked_promotional_sent: uncheckedSentCount,
            window_days: days,
          },
        );
      }
      return {
        compliant: false,
        violations_found: violationsFound,
        self_reported: true,
        alert_triggered: Boolean(this.alerting),
        checked_at: checkedAt,
      };
    }

    return {
      compliant: true,
      violations_found: 0,
      self_reported: false,
      alert_triggered: false,
      checked_at: checkedAt,
    };
  }
}
