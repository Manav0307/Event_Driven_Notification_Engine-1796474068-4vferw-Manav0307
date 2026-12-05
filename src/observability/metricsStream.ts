import type { Server as SocketIOServer } from 'socket.io';
import type { AnalyticsService } from '../analytics/analyticsService';
import type { CircuitBreakerManager } from '../delivery/circuit-breaker/circuitBreaker';
import type { EventDeduplicator } from '../events/deduplication';
import type { AlertingService } from './alerting';

export interface LiveMetricsSnapshot {
  timestamp: string;
  summary: {
    total_sent: number;
    total_delivered: number;
    overall_delivery_rate: number;
    overall_read_rate: number;
  };
  circuit_breakers: Record<string, string>;
  dedup: {
    events_received: number;
    events_deduplicated: number;
  };
  recent_alerts_count: number;
}

export async function buildLiveMetricsSnapshot(deps: {
  analyticsService: AnalyticsService;
  circuitBreakers: CircuitBreakerManager;
  deduplicator: EventDeduplicator;
  alerting: AlertingService;
}): Promise<LiveMetricsSnapshot> {
  const rates = await deps.analyticsService.getDeliveryRates({ period: '24h' });
  const dedup = deps.deduplicator.generateStormIncidentReport();
  return {
    timestamp: new Date().toISOString(),
    summary: {
      total_sent: rates.summary.total_sent,
      total_delivered: rates.summary.total_delivered,
      overall_delivery_rate: rates.summary.overall_delivery_rate,
      overall_read_rate: rates.summary.overall_read_rate,
    },
    circuit_breakers: deps.circuitBreakers.getAllStates(),
    dedup: {
      events_received: dedup.events_received,
      events_deduplicated: dedup.events_deduplicated,
    },
    recent_alerts_count: deps.alerting.getRecentAlerts().length,
  };
}

export function startLiveMetricsStream(
  io: SocketIOServer,
  deps: {
    analyticsService: AnalyticsService;
    circuitBreakers: CircuitBreakerManager;
    deduplicator: EventDeduplicator;
    alerting: AlertingService;
  },
  intervalMs = 2000,
): NodeJS.Timeout {
  const nsp = io.of('/metrics-stream');
  return setInterval(() => {
    if (nsp.sockets.size === 0) return;
    void buildLiveMetricsSnapshot(deps).then((snap) => {
      nsp.emit('metrics:snapshot', snap);
    });
  }, intervalMs);
}

export const DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Zetheta Wealth — Live Notification Metrics</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #f8fafc; margin: 0; padding: 24px; }
    h1 { margin-top: 0; font-size: 22px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 16px; margin-top: 16px; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 10px; padding: 16px; }
    .label { color: #94a3b8; font-size: 13px; }
    .value { font-size: 26px; font-weight: 700; margin-top: 6px; color: #38bdf8; }
    pre { background: #020617; padding: 12px; border-radius: 8px; overflow-x: auto; font-size: 12px; }
  </style>
  <script src="/socket.io/socket.io.js"></script>
</head>
<body>
  <h1>Zetheta Wealth — Real-Time Notification Metrics</h1>
  <div id="status">Connecting to /metrics-stream...</div>
  <div class="grid">
    <div class="card"><div class="label">Total Sent (24h)</div><div class="value" id="sent">0</div></div>
    <div class="card"><div class="label">Delivery Rate</div><div class="value" id="rate">0%</div></div>
    <div class="card"><div class="label">Storm Deduplicated</div><div class="value" id="dedup">0</div></div>
    <div class="card"><div class="label">Recent Alerts</div><div class="value" id="alerts">0</div></div>
  </div>
  <h3>Circuit Breakers &amp; Raw Telemetry</h3>
  <pre id="raw">{}</pre>
  <script>
    const socket = io('/metrics-stream');
    socket.on('connect', () => { document.getElementById('status').textContent = 'Connected (live)'; });
    socket.on('metrics:snapshot', (s) => {
      document.getElementById('sent').textContent = s.summary.total_sent;
      document.getElementById('rate').textContent = (s.summary.overall_delivery_rate * 100).toFixed(2) + '%';
      document.getElementById('dedup').textContent = s.dedup.events_deduplicated;
      document.getElementById('alerts').textContent = s.recent_alerts_count;
      document.getElementById('raw').textContent = JSON.stringify(s, null, 2);
    });
  </script>
</body>
</html>`;
