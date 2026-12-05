import type {
  DecryptedUserContext,
  NotificationChannel,
  NotificationStatus,
} from '../../database/models/types';
import type { EventCode } from '../../events/taxonomy';
import { getEventDefinition } from '../../events/taxonomy';
import { DndComplianceService } from '../../compliance/dnd/dndService';
import { FrequencyCapService } from '../../compliance/frequency-cap/frequencyCapService';
import { NotificationBudgetService } from '../../compliance/frequency-cap/notificationBudget';
import { QuietHoursService } from '../../compliance/quiet-hours/quietHoursService';
import { BackpressureController, SystemLoadMetrics } from './backpressure';

export type QualificationDecision =
  | 'QUALIFIED'
  | 'SUPPRESSED_DND'
  | 'SUPPRESSED_CAP'
  | 'SUPPRESSED_BUDGET'
  | 'SUPPRESSED_BUDGET_DIGEST'
  | 'DEFERRED_QUIET'
  | 'LOAD_SHED';

export interface QualificationResult {
  qualified: boolean;
  decision: QualificationDecision;
  targetStatus: NotificationStatus;
  actor: string;
  notified_state: boolean;
  delivery_state:
    | 'READY_FOR_DELIVERY'
    | 'DEFERRED_DIGEST'
    | 'DEFERRED_QUIET'
    | 'SKIPPED_SUPPRESSED';
  digest_converted: boolean;
  reason?: string;
  complianceMetadata: Record<string, unknown>;
}

/**
 * Slack Two-Phase Architecture (Section C6.2):
 * Decouples Phase 1: Qualification ("Should we notify?") from
 * Phase 2: Delivery ("How/where to render & send?").
 *
 * Events failing qualification never consume template rendering or queue allocation.
 */
export class EventQualificationService {
  constructor(
    private readonly dndService: DndComplianceService,
    private readonly frequencyCapService: FrequencyCapService,
    private readonly quietHoursService: QuietHoursService,
    private readonly budgetService: NotificationBudgetService,
    private readonly backpressureController?: BackpressureController,
  ) {}

  public async qualify(params: {
    notificationId: string;
    user: DecryptedUserContext;
    eventType: EventCode;
    channel: NotificationChannel;
    priority?: number;
    quietHoursOverride?: boolean;
    systemLoadMetrics?: SystemLoadMetrics;
    now?: Date;
  }): Promise<QualificationResult> {
    const def = getEventDefinition(params.eventType);
    const priority = params.priority ?? def.priority;

    // 1. Backpressure Load-Shedding (Robinhood C4.3)
    if (this.backpressureController && params.systemLoadMetrics) {
      const bp = this.backpressureController.evaluate({
        priority,
        isRegulatoryMandate: def.is_regulatory_mandate,
        metrics: params.systemLoadMetrics,
      });
      if (!bp.allowed) {
        return {
          qualified: false,
          decision: 'LOAD_SHED',
          targetStatus: 'QUIET',
          actor: 'backpressure_controller',
          notified_state: false,
          delivery_state: 'DEFERRED_DIGEST',
          digest_converted: true,
          reason: bp.reason ?? 'LOAD_SHED_TO_DIGEST',
          complianceMetadata: {
            load_level: bp.loadLevel,
            suppression_reason: bp.reason ?? 'LOAD_SHED_TO_DIGEST',
          },
        };
      }
    }

    // 2. TRAI DND & Explicit Channel Consent
    const dndResult = await this.dndService.evaluate({
      userId: params.user.id,
      phoneHash: params.user.phone_hash,
      eventType: params.eventType,
      channel: params.channel,
    });

    if (!dndResult.allowed) {
      return {
        qualified: false,
        decision: 'SUPPRESSED_DND',
        targetStatus: 'DND',
        actor: 'dnd_compliance',
        notified_state: false,
        delivery_state: 'SKIPPED_SUPPRESSED',
        digest_converted: false,
        reason: dndResult.reason ?? dndResult.dnd_result,
        complianceMetadata: { ...dndResult },
      };
    }

    // 3. Slack Notification Budget (15 units/day, CRITICAL=0, HIGH=3, MEDIUM=2, LOW=1)
    const budgetResult = await this.budgetService.evaluateAndConsume({
      userId: params.user.id,
      notificationId: params.notificationId,
      eventType: params.eventType,
      priority,
      now: params.now,
    });

    if (!budgetResult.allowed) {
      const isDigest = budgetResult.action === 'CONVERT_TO_DIGEST';
      return {
        qualified: false,
        decision: isDigest ? 'SUPPRESSED_BUDGET_DIGEST' : 'SUPPRESSED_BUDGET',
        targetStatus: isDigest ? 'QUIET' : 'CAPPED',
        actor: 'notification_budget',
        notified_state: false,
        delivery_state: isDigest ? 'DEFERRED_DIGEST' : 'SKIPPED_SUPPRESSED',
        digest_converted: isDigest,
        reason: budgetResult.reason ?? 'BUDGET_EXHAUSTED',
        complianceMetadata: {
          ...dndResult,
          budget: budgetResult,
        },
      };
    }

    // 4. Sliding-Window Frequency Capping
    const capResult = await this.frequencyCapService.checkAndConsume({
      userId: params.user.id,
      eventType: params.eventType,
      channel: params.channel,
      notificationId: params.notificationId,
      nowMs: params.now?.getTime(),
    });

    if (!capResult.allowed) {
      return {
        qualified: false,
        decision: 'SUPPRESSED_CAP',
        targetStatus: 'CAPPED',
        actor: 'frequency_cap_engine',
        notified_state: false,
        delivery_state: 'SKIPPED_SUPPRESSED',
        digest_converted: false,
        reason: `Capped by ${capResult.capped_by}`,
        complianceMetadata: {
          ...dndResult,
          budget: budgetResult,
          frequency_cap: capResult,
        },
      };
    }

    // 5. Timezone-Aware Quiet Hours
    const quietResult = await this.quietHoursService.evaluateAndQueue({
      userId: params.user.id,
      notificationId: params.notificationId,
      priority,
      timezone: params.user.timezone,
      quietStart: params.user.quiet_hours_start,
      quietEnd: params.user.quiet_hours_end,
      quietHoursOverride: params.quietHoursOverride,
      now: params.now,
    });

    if (quietResult.in_quiet_hours) {
      return {
        qualified: false,
        decision: 'DEFERRED_QUIET',
        targetStatus: 'QUIET',
        actor: 'quiet_hours_enforcer',
        notified_state: false,
        delivery_state: 'DEFERRED_QUIET',
        digest_converted: Boolean(quietResult.aggregate_morning_digest),
        reason: 'QUIET_HOURS_DEFERRED',
        complianceMetadata: {
          ...dndResult,
          budget: budgetResult,
          frequency_cap: capResult,
          quiet_hours: quietResult,
        },
      };
    }

    // Passed all Phase 1 Qualification gates
    return {
      qualified: true,
      decision: 'QUALIFIED',
      targetStatus: 'ROUTED',
      actor: 'qualification_engine',
      notified_state: true,
      delivery_state: 'READY_FOR_DELIVERY',
      digest_converted: false,
      complianceMetadata: {
        dnd_checked: dndResult.dnd_checked,
        dnd_check_timestamp: dndResult.dnd_check_timestamp,
        dnd_result: dndResult.dnd_result,
        classification: dndResult.classification,
        regulatory_override: def.is_regulatory_mandate,
        budget_cost: budgetResult.cost,
        budget_remaining: budgetResult.remainingBudget,
        frequency_cap_checked: true,
        frequency_cap_result: capResult.bypassed_reason ?? 'WITHIN_LIMITS',
        quiet_hours_bypassed: quietResult.bypassed,
      },
    };
  }
}
