import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';
const AUTH_TOKEN = __ENV.AUTH_TOKEN || '';

export const options = {
  scenarios: {
    normal_load: {
      executor: 'constant-arrival-rate',
      rate: 25,
      timeUnit: '1s',
      duration: '30s',
      preAllocatedVUs: 20,
      maxVUs: 100,
    },
    market_crash_burst: {
      executor: 'constant-arrival-rate',
      startTime: '35s',
      rate: 250,
      timeUnit: '1s',
      duration: '30s',
      preAllocatedVUs: 100,
      maxVUs: 400,
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<250', 'p(99)<500'],
  },
};

export default function () {
  const isCritical = Math.random() < 0.1;
  const eventId = `EVT-K6-${__VU}-${__ITER}-${Date.now()}`;
  const payload = isCritical
    ? {
        event_type: 'RISK-001',
        event_id: eventId,
        source_system: 'k6_crash_sim',
        timestamp: new Date().toISOString(),
        priority: 1,
        user_id: 'usr_a1b2c3d4-e5f6-7890-abcd-ef1234567890',
        payload: {
          shortfall_amount: 125000,
          current_margin: 375000,
          required_margin: 500000,
          deadline: new Date(Date.now() + 3600000).toISOString(),
          auto_square_off_time: new Date(Date.now() + 7200000).toISOString(),
        },
        idempotency_key: eventId,
      }
    : {
        event_type: 'MKTX-001',
        event_id: eventId,
        source_system: 'k6_market_sim',
        timestamp: new Date().toISOString(),
        user_id: 'usr_a1b2c3d4-e5f6-7890-abcd-ef1234567890',
        payload: {
          stock_name: 'RELIANCE',
          target_price: 2500,
          current_price: 2515,
          direction: 'ABOVE',
        },
        idempotency_key: eventId,
      };

  const headers = {
    'Content-Type': 'application/json',
    ...(AUTH_TOKEN ? { Authorization: `Bearer ${AUTH_TOKEN}` } : {}),
  };

  const res = http.post(`${BASE_URL}/api/v1/events`, JSON.stringify(payload), { headers });
  check(res, {
    'accepted 202 or capped/conflict': (r) => r.status === 202 || r.status === 409,
  });
  sleep(0.01);
}
