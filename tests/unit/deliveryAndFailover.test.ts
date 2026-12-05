import { resetEnvCache } from '../../src/config/env';
import { ProviderCircuitBreaker } from '../../src/delivery/circuit-breaker/circuitBreaker';
import { Msg91SmsProvider } from '../../src/delivery/providers/msg91Provider';
import { ProviderRegistry } from '../../src/delivery/providers/providerRegistry';
import { TwilioSmsProvider } from '../../src/delivery/providers/twilioProvider';
import { resolveProviderEffectiveMode } from '../../src/delivery/providers/types';
import {
  calculateRetryDelayMs,
  getRetryPolicyForPriority,
} from '../../src/delivery/retry/retryService';
import { ChannelRoutingEngine } from '../../src/notifications/routing/channelScoringEngine';

describe('Phase 2 Delivery Providers, Hybrid Mode, Circuit Breaker, Routing & Retry Policy', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    resetEnvCache();
  });

  it('supports hybrid mode where configured providers are live and missing providers fall back to mock', () => {
    process.env.PROVIDER_MODE = 'hybrid';
    process.env.ALLOW_MOCK_FALLBACK = 'true';
    process.env.NODE_ENV = 'development';
    process.env.TWILIO_ACCOUNT_SID = 'AC123';
    process.env.TWILIO_AUTH_TOKEN = 'tok123';
    process.env.TWILIO_FROM_NUMBER = '+15550001111';
    delete process.env.MSG91_AUTH_KEY;
    resetEnvCache();

    const msg91 = new Msg91SmsProvider();
    const twilio = new TwilioSmsProvider();
    expect(msg91.getEffectiveMode()).toBe('mock');
    expect(twilio.getEffectiveMode()).toBe('live');
  });

  it('marks unconfigured providers as disabled in strict production mode', () => {
    process.env.PROVIDER_MODE = 'hybrid';
    process.env.ALLOW_MOCK_FALLBACK = 'false';
    process.env.NODE_ENV = 'production';
    resetEnvCache();

    expect(resolveProviderEffectiveMode(false)).toBe('disabled');
    expect(resolveProviderEffectiveMode(true)).toBe('live');

    const registry = new ProviderRegistry();
    // Socket.io in-app and webhook remain available; external unconfigured SMS providers are excluded
    expect(registry.getProvidersForChannel('sms')).toHaveLength(0);
    expect(registry.getProvidersForChannel('in_app').length).toBe(1);
  });

  it('transitions CircuitBreaker CLOSED -> OPEN -> HALF_OPEN -> CLOSED and back to OPEN on probe failure', () => {
    const transitions: string[] = [];
    const cb = new ProviderCircuitBreaker(
      'msg91',
      { failureThreshold: 5, windowMs: 60_000, openDurationMs: 60_000 },
      (e) => transitions.push(`${e.from}->${e.to}`),
    );

    const t0 = 1_000_000;
    for (let i = 0; i < 5; i++) {
      expect(cb.canExecute(t0 + i * 100)).toBe(true);
      cb.recordFailure('HTTP 503', t0 + i * 100);
    }
    expect(cb.getState(t0 + 500)).toBe('OPEN');
    expect(cb.canExecute(t0 + 10_000)).toBe(false);

    // After 60s -> HALF_OPEN, allow single probe
    expect(cb.canExecute(t0 + 61_000)).toBe(true);
    expect(cb.getState(t0 + 61_000)).toBe('HALF_OPEN');
    expect(cb.canExecute(t0 + 61_001)).toBe(false);

    // Probe failure re-opens circuit
    cb.recordFailure('Probe timeout', t0 + 61_100);
    expect(cb.getState(t0 + 61_200)).toBe('OPEN');

    // Second cooldown -> probe success restores CLOSED
    expect(cb.canExecute(t0 + 122_000)).toBe(true);
    cb.recordSuccess(t0 + 122_100);
    expect(cb.getState(t0 + 122_100)).toBe('CLOSED');
    expect(transitions).toEqual([
      'CLOSED->OPEN',
      'OPEN->HALF_OPEN',
      'HALF_OPEN->OPEN',
      'OPEN->HALF_OPEN',
      'HALF_OPEN->CLOSED',
    ]);
  });

  it('scores channels prioritizing regulatory mandates, user engagement, and cost budgets', () => {
    const router = new ChannelRoutingEngine();
    const res = router.scoreAndOrderChannels({
      eventType: 'RISK-001',
      preferredChannels: ['email', 'push'],
      engagementByChannel: {
        push: { deliveryRate: 0.5, openRate: 0.1 },
        sms: { deliveryRate: 0.98, openRate: 0.9 },
      },
      dailyBudgetRemainingPaisa: 5,
    });

    // Mandatory sms & push cannot be dropped by cost budget; email costs 3 <= 5 so included
    expect(res.mandatoryChannels).toEqual(expect.arrayContaining(['sms', 'push']));
    expect(res.orderedChannels).toEqual(expect.arrayContaining(['sms', 'push', 'email']));

    const nonRegBudget = router.scoreAndOrderChannels({
      eventType: 'MKTX-004',
      preferredChannels: ['whatsapp', 'email', 'push'],
      dailyBudgetRemainingPaisa: 10,
    });
    expect(nonRegBudget.budgetSkippedChannels).toContain('whatsapp');
    expect(nonRegBudget.orderedChannels).not.toContain('whatsapp');
  });

  it('computes exponential backoff with jitter capped at priority maxDelay', () => {
    expect(getRetryPolicyForPriority(1).maxRetries).toBe(10);
    expect(getRetryPolicyForPriority(5).maxRetries).toBe(2);

    // HIGH (priority=2): attempt 1 -> 1000 * 2^0 + 250 = 1250ms; attempt 2 -> 2250ms
    expect(calculateRetryDelayMs(2, 1, () => 250)).toBe(1250);
    expect(calculateRetryDelayMs(2, 2, () => 250)).toBe(2250);
    // Capped at maxDelayMs (60_000 for CRITICAL)
    expect(calculateRetryDelayMs(1, 10, () => 500)).toBe(60_000);
  });
});
