import type Redis from 'ioredis';
import { AuthService } from '../../src/api/middleware/authMiddleware';
import { RATE_LIMITS, SlidingWindowRateLimiter } from '../../src/api/middleware/rateLimiter';
import { computeWebhookHmac, verifyWebhookSignature } from '../../src/api/middleware/webhookAuth';
import { AlertingService } from '../../src/observability/alerting';
import { metricsService } from '../../src/observability/metrics';

describe('Phase 2 Security (JWT/RBAC, Rate Limiting, Webhooks) & Observability', () => {
  it('issues 1h access tokens and rotates single-use refresh tokens with reuse detection', async () => {
    const store = new Map<string, string>();
    const mockRedis = {
      set: async (k: string, v: string) => {
        store.set(k, v);
        return 'OK';
      },
      get: async (k: string) => store.get(k) ?? null,
      del: async (k: string) => (store.delete(k) ? 1 : 0),
    } as unknown as Redis;

    const auth = new AuthService(mockRedis);
    const pair = auth.issueTokenPair('svc_trading', 'SERVICE');
    expect(pair.expires_in_seconds).toBe(3600);

    const claims = auth.verifyAccessToken(pair.access_token);
    expect(claims.sub).toBe('svc_trading');
    expect(claims.role).toBe('SERVICE');

    const rotated = await auth.rotateRefreshToken(pair.refresh_token);
    expect(rotated.access_token).toBeTruthy();

    // Reusing old refresh token must fail
    await expect(auth.rotateRefreshToken(pair.refresh_token)).rejects.toThrow(
      'Refresh token already rotated or revoked',
    );
  });

  it('enforces sliding-window rate limits and rejects bursts exceeding limit', async () => {
    const limiter = new SlidingWindowRateLimiter(null);
    const policy = { ...RATE_LIMITS.PREFERENCE_UPDATE, limit: 3 };
    const now = Date.now();

    expect((await limiter.consume('user_1', policy, now)).allowed).toBe(true);
    expect((await limiter.consume('user_1', policy, now + 100)).allowed).toBe(true);
    expect((await limiter.consume('user_1', policy, now + 200)).allowed).toBe(true);
    expect((await limiter.consume('user_1', policy, now + 300)).allowed).toBe(false);
    // After window passes, allowed again
    expect((await limiter.consume('user_1', policy, now + 61_000)).allowed).toBe(true);
  });

  it('validates provider webhook HMAC signatures using timing-safe comparison', () => {
    const body = JSON.stringify({ external_id: 'msg91_123', status: 'DELIVERED' });
    const sig = computeWebhookHmac(body, 'dev_msg91_webhook_secret');
    expect(verifyWebhookSignature('msg91', body, `sha256=${sig}`)).toBe(true);
    expect(verifyWebhookSignature('msg91', body, 'sha256=deadbeef')).toBe(false);
    expect(verifyWebhookSignature('msg91', body, undefined)).toBe(false);
  });

  it('triggers Section A11.2 alerts when thresholds are exceeded', async () => {
    const alerting = new AlertingService();
    await alerting.evaluateSnapshot({
      dlqDepth: 150,
      p99CriticalLatencySec: 42,
      failureRate: 0.08,
      kafkaLag: 15000,
      pctUsersHittingCap: 0.6,
    });

    const names = alerting.getRecentAlerts().map((a) => a.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'HighDLQDepth',
        'DeliveryLatencySpike',
        'HighFailureRate',
        'KafkaConsumerLag',
        'FrequencyCapExhaustion',
      ]),
    );
  });

  it('exposes all 9 required Prometheus metrics at /metrics format', async () => {
    metricsService.eventsReceivedTotal.inc({ event_type: 'RISK-001', priority: '1' });
    metricsService.deliveryTotal.inc({ channel: 'sms', provider: 'msg91', status: 'DELIVERED' });
    metricsService.deliveryLatencySeconds.observe({ channel: 'sms', priority: '1' }, 1.2);
    metricsService.frequencyCapHitsTotal.inc({ cap_type: 'global_daily', event_type: 'MKTX-003' });
    metricsService.dndBlocksTotal.inc({ classification: 'PROMOTIONAL' });
    metricsService.dlqDepth.set(2);
    metricsService.retryTotal.inc({ attempt: '1', provider: 'msg91' });
    metricsService.kafkaConsumerLag.set(
      { topic: 'notification-critical', partition: '0', consumer_group: 'cg-critical' },
      5,
    );
    metricsService.providerCircuitState.set({ provider: 'msg91' }, 0);

    const text = await metricsService.getMetricsText();
    expect(text).toContain('notification_events_received_total');
    expect(text).toContain('notification_delivery_total');
    expect(text).toContain('notification_delivery_latency_seconds');
    expect(text).toContain('notification_frequency_cap_hits_total');
    expect(text).toContain('notification_dnd_blocks_total');
    expect(text).toContain('notification_dlq_depth');
    expect(text).toContain('notification_retry_total');
    expect(text).toContain('kafka_consumer_lag');
    expect(text).toContain('delivery_provider_circuit_state');
  });
});
