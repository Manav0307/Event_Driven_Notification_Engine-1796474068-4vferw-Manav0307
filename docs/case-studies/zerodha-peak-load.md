# Zerodha Kite 150K Peak Order Load & 20x Spike Architecture (Sections C1.4 & C4.3)

## 1. Benchmark Target
- **Peak Volume:** 150,000 simultaneous order executions (`TXNX-001` Buy, `TXNX-002` Sell).
- **Latency SLA:** **P95 delivery < 5 seconds** across multi-channel fan-out (`SMS`, `Push`, `Email`).
- **20x Overload Resilience:** Sustain 20x normal traffic spikes without priority inversion on `RISK-001` margin calls.

## 2. How Our Architecture Handles 150K Peak & 20x Spikes
1. **Dedicated Priority Pipelines:** `CRITICAL` margin calls (`RISK-*`) run on `notification-critical` (`cg-critical-notifications`) while order executions (`TXNX-*`) scale horizontally across 12+ partitions on `notification-events`.
2. **Client-Side & Ingestion Deduplication:** Redis `SET NX EX` drops duplicate order-webhook retries before fan-out.
3. **Load-Shedding Backpressure (`BackpressureController`):** Under `ELEVATED` or `CRITICAL_OVERLOAD` queue depth/lag, `LOW` (`priority=5`) engagement notifications defer to digest while `CRITICAL` (`1`) and `HIGH` (`2`) retain 100% precedence.
4. **Full Load Telemetry Tracked:**
   - **Throughput (`req/s` & `msg/s`)** via k6 `http_reqs` & `runZerodhaPeakOrderSimulation()`
   - **P95 / P99 Latency** via `notification_delivery_latency_seconds` & k6 `zerodha_ingestion_latency_ms`
   - **Queue Depth & Kafka Consumer Lag** via `/metrics` `kafka_consumer_lag` & `telemetry_poller`
   - **Retry Rate & DLQ Count** via `notification_retry_total` & `notification_dlq_depth`

## 3. Running Locally Against Docker Desktop
```bash
docker-compose up -d
npm run migrate:latest && npm run seed
k6 run tests/load/k6-zerodha-150k.js
```
