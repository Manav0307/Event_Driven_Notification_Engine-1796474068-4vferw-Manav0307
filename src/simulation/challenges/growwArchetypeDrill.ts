import {
  ChannelRoutingDecision,
  ChannelRoutingEngine,
} from '../../notifications/routing/channelScoringEngine';
import { UserFeatureStore, UserFeatureVector } from '../../preferences/featureStore';

export interface ArchetypeRoutingOutput {
  archetype: 'active_trader' | 'passive_sip_investor' | 'dormant_user';
  user_id: string;
  primary_channel: string;
  recommended_digest_mode: 'immediate' | 'weekly_digest';
  decision: ChannelRoutingDecision;
}

/**
 * Implements Groww Section C5.5 Simulation Scenario:
 * Routes an MKTX-004 (52-Week High) event across three distinct user archetypes
 * using sub-2ms Redis Feature Store vectors.
 */
export async function runGrowwArchetypeSimulation(
  featureStore: UserFeatureStore,
): Promise<ArchetypeRoutingOutput[]> {
  const router = new ChannelRoutingEngine();

  const archetypes: Array<{
    name: 'active_trader' | 'passive_sip_investor' | 'dormant_user';
    vector: UserFeatureVector;
  }> = [
    {
      name: 'active_trader',
      vector: {
        user_id: 'usr_archetype_trader',
        activity_7d_sessions_per_day: 15,
        days_since_last_login: 0,
        channel_engagement: { push: 0.92, email: 0.35, whatsapp: 0.45, in_app: 0.88 },
        product_affinity: { equities: 0.95, mutual_funds: 0.25, derivatives: 0.8 },
        risk_tolerance: 'aggressive',
        preferred_digest_mode: 'immediate',
        updated_at: new Date().toISOString(),
      },
    },
    {
      name: 'passive_sip_investor',
      vector: {
        user_id: 'usr_archetype_passive',
        activity_7d_sessions_per_day: 0.4,
        days_since_last_login: 5,
        channel_engagement: { push: 0.15, email: 0.88, whatsapp: 0.3, in_app: 0.2 },
        product_affinity: { equities: 0.2, mutual_funds: 0.95, derivatives: 0.0 },
        risk_tolerance: 'conservative',
        preferred_digest_mode: 'weekly_digest',
        updated_at: new Date().toISOString(),
      },
    },
    {
      name: 'dormant_user',
      vector: {
        user_id: 'usr_archetype_dormant',
        activity_7d_sessions_per_day: 0,
        days_since_last_login: 30,
        channel_engagement: { push: 0.05, email: 0.1, whatsapp: 0.82, in_app: 0.0 },
        product_affinity: { equities: 0.6, mutual_funds: 0.4, derivatives: 0.0 },
        risk_tolerance: 'moderate',
        preferred_digest_mode: 'immediate',
        updated_at: new Date().toISOString(),
      },
    },
  ];

  const results: ArchetypeRoutingOutput[] = [];
  for (const item of archetypes) {
    await featureStore.setFeatures(item.vector);
    const loaded = await featureStore.getFeatures(item.vector.user_id);
    const decision = router.scoreAndOrderChannels({
      eventType: 'MKTX-004',
      preferredChannels: ['push', 'email'],
      featureVector: loaded,
    });
    results.push({
      archetype: item.name,
      user_id: item.vector.user_id,
      primary_channel: decision.orderedChannels[0] ?? 'email',
      recommended_digest_mode: decision.recommendedDigestMode ?? 'immediate',
      decision,
    });
  }

  return results;
}
