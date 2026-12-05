import type { NotificationChannel } from '../../database/models/types';
import { EventCode, getEventDefinition } from '../../events/taxonomy';

export interface UserChannelEngagement {
  deliveryRate: number; // 0..1
  openRate: number; // 0..1
}

export interface ChannelRoutingDecision {
  orderedChannels: NotificationChannel[];
  mandatoryChannels: NotificationChannel[];
  scores: Record<string, number>;
  budgetSkippedChannels: NotificationChannel[];
}

const CHANNEL_COST_PAISA: Record<NotificationChannel, number> = {
  in_app: 0,
  push: 0,
  webhook: 0,
  email: 3,
  sms: 18,
  whatsapp: 45,
  ivr_call: 200,
};

const DEFAULT_DELIVERY_RATE: Record<NotificationChannel, number> = {
  in_app: 0.99,
  webhook: 0.99,
  sms: 0.96,
  whatsapp: 0.94,
  email: 0.9,
  ivr_call: 0.8,
  push: 0.75,
};

/**
 * 4-Factor Priority-Weighted Channel Scoring Model (Section A3.2):
 * 1. Regulatory Mandate (Non-Negotiable)
 * 2. User Preferences
 * 3. Delivery & Engagement Optimisation
 * 4. Cost Optimisation & Daily/Monthly User Budgets
 */
export class ChannelRoutingEngine {
  public scoreAndOrderChannels(params: {
    eventType: EventCode;
    preferredChannels: NotificationChannel[];
    engagementByChannel?: Partial<Record<NotificationChannel, UserChannelEngagement>>;
    dailyBudgetRemainingPaisa?: number;
  }): ChannelRoutingDecision {
    const def = getEventDefinition(params.eventType);
    const mandatorySet = new Set<NotificationChannel>(
      def.is_regulatory_mandate ? def.mandatory_channels : [],
    );

    const candidateSet = new Set<NotificationChannel>([
      ...params.preferredChannels,
      ...mandatorySet,
    ]);

    const scores: Record<string, number> = {};
    const budgetSkippedChannels: NotificationChannel[] = [];
    const eligible: NotificationChannel[] = [];

    for (const channel of candidateSet) {
      const isMandatory = mandatorySet.has(channel);
      const cost = CHANNEL_COST_PAISA[channel] ?? 0;

      // Priority 4: Enforce cost budget only on non-mandatory channels
      if (
        !isMandatory &&
        params.dailyBudgetRemainingPaisa !== undefined &&
        cost > params.dailyBudgetRemainingPaisa
      ) {
        budgetSkippedChannels.push(channel);
        continue;
      }

      // Priority 1: Regulatory override score
      const regulatoryScore = isMandatory ? 1000 : 0;

      // Priority 2: User explicit preference score
      const prefScore = params.preferredChannels.includes(channel) ? 200 : 0;

      // Priority 3: Historical delivery & open engagement score
      const eng = params.engagementByChannel?.[channel];
      const deliveryRate = eng?.deliveryRate ?? DEFAULT_DELIVERY_RATE[channel] ?? 0.8;
      const openRate = eng?.openRate ?? 0.35;
      const engagementScore = deliveryRate * 60 + openRate * 40;

      // Priority 4: Cost efficiency bonus (lower cost = higher bonus)
      const costPenalty = def.priority === 1 ? cost * 0.05 : cost * 0.5;

      scores[channel] = Math.round((regulatoryScore + prefScore + engagementScore - costPenalty) * 100) / 100;
      eligible.push(channel);
    }

    eligible.sort((a, b) => (scores[b] ?? 0) - (scores[a] ?? 0));

    return {
      orderedChannels: eligible,
      mandatoryChannels: Array.from(mandatorySet),
      scores,
      budgetSkippedChannels,
    };
  }
}
