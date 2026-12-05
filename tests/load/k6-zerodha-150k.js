import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Gauge, Rate, Trend } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';
const AUTH_TOKEN = __ENV.AUTH_TOKEN || '';

// Custom telemetry trends/gauges matching Part C requirements
const ingestionLatencyMs = new Trend('zerodha_ingestion_latency_ms');
const retryRateMetric = new Rate('zerodha_retry_or_transient_rate');
const dlqDepthGauge = new Gauge('zerodha_observed_dlq_depth');
const consumerLagGauge = new Gauge('zerodha_observed_kafka_lag');
const queueDepthGauge = new Gauge('zerodha_observed_queue_depth');
const dedupCounter = new Counter('zerodha_dedup_blocked_total');

export const options = {
  scenarios: {
    // Section C1.4: Zerodha 150K simultaneous order executions burst (1,500+ req/s target)
    zerodha_150k_order_burst: {
      executor: 'ramping-arrival-rate',
      startRate: 100,
      timeUnit: '1s',
      preAllocatedVUs: 200,
      maxVUs: 800,
      stages: [
        { target: 500, duration: '15s' },
        { target: 1500, duration: '45s' },
        { target: 2500, duration: '30s' }, // 20x peak spike (Section C4.3)
        { target: 100, duration: '10s' },
      ],
    },
    // Background Prometheus telemetry scraper tracking queue depth, consumer lag, retries, and DLQ
    telemetry_poller: {
      executor: 'constant-arrival-rate',
      rate: 1,
      timeUnit: '2s',
      duration: '100s',
      preAllocatedVUs: 1,
      maxVUs: 2,
      exec: 'pollMetrics',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<5000', 'p(99)<8000'],
    zerodha_ingestion_latency_ms: ['p(95)<500'],
  },
};

function parsePromGauge(body, metricName) {
  const re = new RegExp(`^${metricName}(?:\\{[^}]*\\})?\\s+([0-9.eE+-]+)`, 'gm');
  let sum = 0;
  let match;
  while ((match = re.exec(body)) !== null) {
    sum += Number(match[1]);
  }
  return sum;
}

export function pollMetrics() {
  const res = http.get(`${BASE_URL}/metrics`);
  if (res.status === 200) {
    dlqDepthGauge.add(parsePromGauge(res.body, 'notification_dlq_depth'));
    consumerLagGauge.add(parsePromGauge(res.body, 'kafka_consumer_lag'));
    const queued = parsePromGauge(res.body, 'notification_events_received_total');
    const delivered = parsePromGauge(res.body, 'notification_delivery_total');
    queueDepthGauge.add(Math.max(0, queued - delivered));
  }
}

export default function () {
  const isBuy = Math.random() < 0.55;
  const orderNum = `${__VU}-${__ITER}`;
  const eventId = `EVT-ZRD-${orderNum}-${Date.now()}`;

  const payload = isBuy
    ? {
        event_type: 'TXNX-001',
        event_id: eventId,
        source_system: 'order_matching_engine',
        timestamp: new Date().toISOString(),
        priority: 2,
        user_id: 'usr_a1b2c3d4-e5f6-7890-abcd-ef1234567890',
        payload: {
          stock_name: 'RELIANCE',
          qty: 25,
          price: 2540.5,
          total: 63512.5,
          order_id: `ORD-${orderNum}`,
          portfolio_impact: '+0.8%',
        },
        idempotency_key: eventId,
      }
    : {
        event_type: 'TXNX-002',
        event_id: eventId,
        source_system: 'order_matching_engine',
        timestamp: new Date().toISOString(),
        priority: 2,
        user_id: 'usr_a1b2c3d4-e5f6-7890-abcd-ef1234567890',
        payload: {
          stock_name: 'TCS',
          qty: 10,
          price: 3920,
          pnl: 4200,
          tax_implication: 'STCG 20%',
          order_id: `ORD-${orderNum}`,
        },
        idempotency_key: eventId,
      };

  const headers = {
    'Content-Type': 'application/json',
    ...(AUTH_TOKEN ? { Authorization: `Bearer ${AUTH_TOKEN}` } : {}),
  };

  const res = http.post(`${BASE_URL}/api/v1/events`, JSON.stringify(payload), { headers });
  ingestionLatencyMs.add(res.timings.duration);
  retryRateMetric.add(res.status === 503 || res.status === 429);
  if (res.status === 409) {
    dedupCounter.add(1);
  }

  check(res, {
    'accepted 202 or deduplicated 409': (r) => r.status === 202 || r.status === 409,
  });
  sleep(0.005);
}
