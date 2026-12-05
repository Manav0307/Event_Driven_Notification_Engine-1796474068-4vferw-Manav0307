# Performance Benchmarks & Query Execution Analysis

## 1. Daily Delivery Rate Query & `EXPLAIN ANALYZE` Plan (Section A12 Q5)

```sql
EXPLAIN ANALYZE
SELECT
  channel,
  priority,
  COUNT(*) FILTER (WHERE status IN ('SENT','DELIVERED','READ','FAILED','DLQ','BOUNCED')) AS total_sent,
  COUNT(*) FILTER (WHERE status IN ('DELIVERED','READ')) AS total_delivered,
  ROUND(AVG(EXTRACT(EPOCH FROM (delivered_at - created_at)) * 1000)) AS avg_latency_ms,
  SUM(COALESCE(cost_paisa, 0)) AS total_cost_paisa
FROM notifications
WHERE created_at >= NOW() - INTERVAL '7 days'
  AND created_at <= NOW()
GROUP BY channel, priority;
```

### Expected PostgreSQL 15 Execution Behavior
- **Partition Pruning:** Declarative `PARTITION BY RANGE (created_at)` prunes all historical monthly partitions outside the 7-day window (`Subplans Removed`).
- **Index Support:** `idx_notifications_created_brin` (`BRIN` on `created_at`) provides tiny memory footprint (~KB vs GB B-tree) to locate relevant disk blocks, while `idx_notifications_event_created` accelerates event-filtered aggregations.
- **At 30-day scale (~60M rows @ 2M/day):** Partition pruning limits scan to 1–2 active monthly partitions; paired with a CQRS hourly materialised rollup table or Redis real-time counters, API response latency stays `< 25 ms`.

## 2. k6 Load Test Scenarios (`tests/load/k6-scenarios.js`)
- **Normal Load (2M/day equivalent):** ~24 events/sec sustained -> Target P99 API ingestion `< 50 ms`.
- **Peak Load (10x):** ~240 events/sec -> Target zero `5xx`, Redis Lua cap checks `< 2 ms`.
- **Market Crash Burst (20x):** Mixed `RISK-001` (`priority=1`) and `MKTX-001` burst verifying zero priority inversion on `notification-critical` vs `notification-events`.
