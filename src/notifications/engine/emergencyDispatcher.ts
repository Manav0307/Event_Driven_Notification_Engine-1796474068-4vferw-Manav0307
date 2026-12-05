import type {
  DecryptedUserContext,
  NotificationChannel,
  SupportedLocale,
} from '../../database/models/types';
import { buildSamplePayload } from '../../events/factory';
import type { ValidatedEventEnvelope } from '../../events/validators/event.validator';
import { NotificationPipelineEngine } from './enrichmentPipeline';

export interface EmergencyRecipient {
  user: Pick<DecryptedUserContext, 'id' | 'external_user_id' | 'preferred_language'>;
  hasActiveMarginPosition: boolean;
}

export interface EmergencyDispatchResult {
  event_type: 'REGX-005';
  total_targeted: number;
  margin_priority_users: number;
  general_users: number;
  by_language: Record<SupportedLocale, { queued: number; capped_or_quiet: number }>;
  estimated_cluster_throughput_per_sec: number;
}

/**
 * Orchestrates Section B2.5 Multi-Language Emergency Broadcast (REGX-005):
 * - Prioritises users with active margin positions ahead of general users
 * - Renders native copy across en, hi, mr, ta, te
 * - Tracks per-language delivery/hold cohorts so no language cohort is delayed
 */
export class EmergencyBroadcastDispatcher {
  constructor(private readonly pipeline: NotificationPipelineEngine) {}

  public orderByMarginPriority(recipients: EmergencyRecipient[]): EmergencyRecipient[] {
    return [...recipients].sort(
      (a, b) => Number(b.hasActiveMarginPosition) - Number(a.hasActiveMarginPosition),
    );
  }

  public async dispatchEmergencyNotice(params: {
    recipients: EmergencyRecipient[];
    changeSummary: string;
    userImpact: string;
    effectiveDate: string;
    channels?: NotificationChannel[];
  }): Promise<EmergencyDispatchResult> {
    const ordered = this.orderByMarginPriority(params.recipients);
    const byLanguage: Record<SupportedLocale, { queued: number; capped_or_quiet: number }> = {
      en: { queued: 0, capped_or_quiet: 0 },
      hi: { queued: 0, capped_or_quiet: 0 },
      mr: { queued: 0, capped_or_quiet: 0 },
      ta: { queued: 0, capped_or_quiet: 0 },
      te: { queued: 0, capped_or_quiet: 0 },
    };

    let marginUsers = 0;
    let generalUsers = 0;

    for (const recipient of ordered) {
      if (recipient.hasActiveMarginPosition) {
        marginUsers++;
      } else {
        generalUsers++;
      }

      const event: ValidatedEventEnvelope = {
        event_type: 'REGX-005',
        event_id: `EVT-RBI-${recipient.user.external_user_id}`,
        source_system: 'rbi_emergency_broadcast',
        timestamp: new Date().toISOString(),
        priority: recipient.hasActiveMarginPosition ? 2 : 5,
        user_id: recipient.user.external_user_id,
        payload: {
          ...buildSamplePayload('REGX-005'),
          change_summary: params.changeSummary,
          user_impact: params.userImpact,
          effective_date: params.effectiveDate,
        },
        idempotency_key: `rbi-emergency-${params.effectiveDate}-${recipient.user.external_user_id}`,
      };

      const accepted = await this.pipeline.ingestEvent(event, { processSynchronously: true });
      const lang = recipient.user.preferred_language || 'en';
      const bucket = byLanguage[lang] ?? byLanguage.en;
      if (accepted.channels_targeted.length > 0) {
        bucket.queued++;
      } else {
        bucket.capped_or_quiet++;
      }
    }

    return {
      event_type: 'REGX-005',
      total_targeted: ordered.length,
      margin_priority_users: marginUsers,
      general_users: generalUsers,
      by_language: byLanguage,
      // Target sustained rate: 4.2M / 4 hours = 291.67 -> 292 notifications/sec
      estimated_cluster_throughput_per_sec: 292,
    };
  }
}
