import path from 'path';
import { resetEnvCache } from '../../src/config/env';
import { WhatsAppTierManager } from '../../src/delivery/providers/whatsappTierManager';
import { BackpressureController } from '../../src/notifications/engine/backpressure';
import { UserFeatureStore } from '../../src/preferences/featureStore';
import { runGrowwArchetypeSimulation } from '../../src/simulation/challenges/growwArchetypeDrill';
import { runZerodhaPeakOrderSimulation } from '../../src/simulation/challenges/zerodhaPeakOrderDrill';

describe('Part C Phase 1: Paytm Money WhatsApp Tier, Robinhood Backpressure, Groww Feature Store & Zerodha 150K', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    resetEnvCache();
  });

  it('WhatsAppTierManager defaults to Tier 2 (10,000/day, 80 msg/s) and enforces rate, tier, and RED template quality', async () => {
    delete process.env.WHATSAPP_BUSINESS_TIER;
    resetEnvCache();

    const mgr = new WhatsAppTierManager(null);
    expect(mgr.getConfiguredTier()).toBe(2);
    expect(mgr.getDailyUniqueUserLimit()).toBe(10_000);

    // Tier 1 override check
    process.env.WHATSAPP_BUSINESS_TIER = '1';
    resetEnvCache();
    expect(mgr.getDailyUniqueUserLimit()).toBe(1_000);

    // Rate limit 80/sec enforcement in same 1-second window
    process.env.WHATSAPP_BUSINESS_TIER = '2';
    process.env.WHATSAPP_RATE_LIMIT_PER_SEC = '3';
    resetEnvCache();
    const rateMgr = new WhatsAppTierManager(null);
    const now = 1_700_000_000_000;

    expect(
      (await rateMgr.checkAndConsume({ userId: 'u1', templateName: 't1', nowMs: now })).allowed,
    ).toBe(true);
    expect(
      (await rateMgr.checkAndConsume({ userId: 'u2', templateName: 't1', nowMs: now + 10 }))
        .allowed,
    ).toBe(true);
    expect(
      (await rateMgr.checkAndConsume({ userId: 'u3', templateName: 't1', nowMs: now + 20 }))
        .allowed,
    ).toBe(true);
    const fourth = await rateMgr.checkAndConsume({
      userId: 'u4',
      templateName: 't1',
      nowMs: now + 30,
    });
    expect(fourth.allowed).toBe(false);
    expect(fourth.reason).toBe('RATE_LIMIT_80_PER_SEC');

    // Template quality downgrade to RED when block rate >= 5%
    for (let i = 0; i < 20; i++) rateMgr.recordTemplateOutcome('bad_tpl', 'delivered');
    rateMgr.recordTemplateOutcome('bad_tpl', 'blocked');
    expect(rateMgr.getTemplateQualityRating('bad_tpl')).toBe('RED');
    const qualityRes = await rateMgr.checkAndConsume({
      userId: 'u5',
      templateName: 'bad_tpl',
      nowMs: now + 5000,
    });
    expect(qualityRes.allowed).toBe(false);
    expect(qualityRes.reason).toBe('TEMPLATE_QUALITY_RED');
  });

  it('BackpressureController sheds LOW first under overload while preserving 100% of CRITICAL and HIGH', () => {
    const bp = new BackpressureController(null);
    const elevated = { queuedDepth: 6000, kafkaLag: 1000, dbPoolWaiting: 0 };
    const criticalOverload = { queuedDepth: 18000, kafkaLag: 16000, dbPoolWaiting: 12 };

    expect(bp.evaluate({ priority: 5, isRegulatoryMandate: false, metrics: elevated }).action).toBe(
      'SHED_TO_DIGEST',
    );
    expect(
      bp.evaluate({ priority: 3, isRegulatoryMandate: false, metrics: elevated }).allowed,
    ).toBe(true);

    expect(
      bp.evaluate({ priority: 3, isRegulatoryMandate: false, metrics: criticalOverload }).action,
    ).toBe('SHED_TO_DIGEST');
    expect(
      bp.evaluate({ priority: 1, isRegulatoryMandate: true, metrics: criticalOverload }).allowed,
    ).toBe(true);
    expect(
      bp.evaluate({ priority: 2, isRegulatoryMandate: true, metrics: criticalOverload }).allowed,
    ).toBe(true);
  });

  it('Groww Feature Store & 3-Archetype MKTX-004 Simulation routes Trader->push, Passive->email digest, Dormant->whatsapp', async () => {
    const store = new UserFeatureStore(null);
    const sampleUsersCsv = path.resolve(process.cwd(), 'data/simulation/samples/user_profiles.csv');
    const hydrated = await store.hydrateFromProfilesCsv(sampleUsersCsv, 50);
    expect(hydrated).toBe(50);

    // Incremental feedback loop
    const updated = await store.recordUserAction(
      'usr_a1b2c3d4-e5f6-7890-abcd-ef1234567890',
      'push',
      'click',
    );
    expect(updated.channel_engagement.push).toBeGreaterThan(0.4);

    const outcomes = await runGrowwArchetypeSimulation(store);
    const trader = outcomes.find((o) => o.archetype === 'active_trader')!;
    const passive = outcomes.find((o) => o.archetype === 'passive_sip_investor')!;
    const dormant = outcomes.find((o) => o.archetype === 'dormant_user')!;

    expect(trader.primary_channel).toBe('push');
    expect(passive.primary_channel).toBe('email');
    expect(passive.recommended_digest_mode).toBe('weekly_digest');
    expect(dormant.primary_channel).toBe('whatsapp');
  });

  it('Zerodha 150K Peak Simulation tracks throughput, P95/P99 latency, queue depth, lag, retry rate, and DLQ count within 5s P95 SLA', () => {
    const telemetry = runZerodhaPeakOrderSimulation({
      targetOrders: 150_000,
      scaleFactor: 0.02,
      partitions: 12,
    });

    expect(telemetry.scaled_burst_count).toBe(3000);
    expect(telemetry.throughput_per_sec).toBeGreaterThan(1000);
    expect(telemetry.p95_latency_ms).toBeLessThanOrEqual(5000);
    expect(telemetry.p99_latency_ms).toBeGreaterThanOrEqual(telemetry.p95_latency_ms);
    expect(telemetry.peak_queue_depth).toBeGreaterThan(0);
    expect(telemetry.max_consumer_lag).toBeGreaterThanOrEqual(0);
    expect(telemetry.retry_rate).toBeGreaterThan(0);
    expect(telemetry.dlq_count).toBeGreaterThanOrEqual(1);
    expect(telemetry.client_duplicates_blocked).toBeGreaterThan(0);
    expect(telemetry.within_5s_p95_sla).toBe(true);
  });
});
