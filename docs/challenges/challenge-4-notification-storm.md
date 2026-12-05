# Challenge 4: The Notification Storm (Section B2.4)

## Scenario
A market data feed bug fires 500 identical `MKTX-001` price-alert events for the same stock within 10 seconds (500 × 150,000 watchers = 75M potential notifications).

## Redis Data Structures & TTL Configuration
- **Idempotency Key:** `dedup:evt:<idempotency_key>` (or `dedup:evt:<event_type>:<source_entity_id>:<floor(ts / 60s)>`).
- **Command:** Atomic `SET <key> 1 EX 300 NX` (`DEDUP_TTL_SECONDS=300`).
- **Storm Telemetry Hashes:** `dedup:stats` (`received`, `deduplicated`, `passed`) and `dedup:patterns` (`<key> -> count`).
- **Prometheus Counter:** `notification_events_deduplicated_total{event_type}`.

## Why It Prevents Both Duplicates AND Missed Legitimate Events
- **No Duplicates:** Atomic `SET ... NX` guarantees only the first event in a 60-second window returns `OK`; all 499 concurrent duplicates return `null` and are dropped before fan-out.
- **No Missed Legitimate Events:** Keys include the time-window bucket (`60s`) and entity ID, and automatically expire after `300s` (or can use caller-supplied unique `idempotency_key`), so legitimate price movements in subsequent windows pass through normally.

## Incident Report Endpoint
`GET /api/v1/analytics/dedup-incidents` returns `events_received`, `events_deduplicated`, `events_passed_through`, `dedup_rate`, `top_duplicate_patterns`, and `incident_summary`.
