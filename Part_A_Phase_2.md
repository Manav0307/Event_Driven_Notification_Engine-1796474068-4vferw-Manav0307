# Part A — Phase 2 Execution Plan: Multi-Channel Delivery, Resilience, Analytics, Security & Observability

**Project:** Event-Driven Notification Engine with Multi-Channel Delivery (`BE-6B`)  
**Source Basis:** `problem_description/01_Problem_Statement_Summary_and_Part_A.txt` (Pages 1–25, Sections A1, A3, A7, A9, A10, A11, A12, A13), aligned with Appendix A (Analytics & Status APIs), Appendix B (Sequence Diagrams), Appendix C, and Section E1–E3.  
**Goal of Phase 2:** Build the downstream delivery & resilience plane (RabbitMQ priority queues, Saga multi-channel routing, 5+ delivery provider adapters, Circuit Breakers & automatic failover, Exponential Backoff Retry Worker & DLQ), CQRS real-time/batch analytics pipeline, full API & PII security hardening, Three Pillars of Observability, load-testing benchmarks, and final assessment documentation (`Document Error Log` + System Design Q&A + Sequence Diagrams).

---

## 1. Phase 2 Scope & Architectural Boundary

Phase 2 picks up notifications placed in `QUEUED` (or scheduled from `QUIET`/`CAPPED`) by Phase 1 and executes **reliable multi-channel delivery, failure recovery, real-time analytics, production security hardening, observability, and load verification**.

### Included Part A Sections
- **A1 (Completion):** RabbitMQ priority routing & DLX/DLQ, Saga multi-channel orchestration, CQRS read models
- **A3:** Multi-Channel Delivery Architecture (Scoring matrix, Routing Decision Engine, `DeliveryProvider` interface, failover & circuit breakers)
- **A7:** Delivery Tracking & Analytics Pipeline (DLR/webhook state updates `SENT -> DELIVERED -> READ / BOUNCED / FAILED`, real-time `< 30s` lag + batch metrics)
- **A9:** Retry Strategy & Dead Letter Queue (Priority-tiered exponential backoff with jitter, Redis sorted-set scheduler, DLQ classification & remediation API)
- **A10 (Full Hardening):** JWT + RBAC (`ADMIN`, `OPERATOR`, `SERVICE`) with refresh token rotation, sliding-window API rate limiting, PII encryption at rest & log masking, 90-day data retention scrubber, GDPR erasure API, webhook signature validation, PG SSL & Redis AUTH
- **A11:** Monitoring & Observability (Prometheus `/metrics`, structured JSON logs with correlation IDs, distributed trace propagation, alerting rules, `/health` probes, graceful shutdown)
- **A12 & A13:** Load Testing (`EXPLAIN ANALYZE`), Sequence Diagrams (Appendix B), System Design Interview Brief, and `README.md -> Document Error Log`

---

## 2. Prerequisites & Decisions Needed From User

Before executing Phase 2, confirm the following:

| Item | Purpose | Default if Unspecified |
| :--- | :--- | :--- |
| Delivery Provider Credentials | Optional sandbox keys for MSG91, Twilio, FCM (service account JSON), WhatsApp Cloud API | Build full HTTP adapters + local deterministic mock/sandbox servers (`Ethereal` for email, local HTTP stubs for MSG91/Twilio/FCM/WhatsApp) controllable via env flags (`PROVIDER_MODE=mock\|sandbox`) |
| Alerting Webhook Target | Section A11.2 alerts (`HighDLQDepth`, `ProviderCircuitOpen`, `DeliveryLatencySpike`, `DNDViolationDetected`) | Webhook / Slack-compatible JSON sink + structured alert log table & Prometheus Alertmanager rules YAML |
| Load Test Target Hardware | Determines whether 2M/day (23 msg/s avg) and 20x crash bursts run locally via Docker or scaled containers | Local Docker Compose k6/Artillery benchmarks with extrapolated cluster sizing documented in `docs/performance-benchmarks.md` |

---

## 3. Workstreams & Production Implementation Tasks

### Workstream 2.1 — RabbitMQ Priority Queues & Delivery Routing Decision Engine (Section A1, A3.1–A3.2, Appendix B)
1. **RabbitMQ Topology (`src/notifications/routing/`):**
   - Configure exchanges and priority queues (`x-max-priority: 10`) per channel (`sms`, `email`, `push`, `whatsapp`, `in_app`, `ivr_call`, `webhook`) with publisher confirms and dedicated Dead-Letter Exchanges (DLX).
   - Critical priority (`priority=1`) maps to RabbitMQ priority `10`; `HIGH (2)` -> `7`; `MEDIUM (3)` -> `4`; `LOW (5)` -> `1`.
2. **4-Factor Channel Routing Decision Engine (Section A3.2):**
   - Evaluate candidate channels strictly in order:
     1. **Priority 1 — Regulatory Mandate (Non-Negotiable):** Force-include SEBI/AMFI/Banking/Exchange mandatory channels (`RISK-001` SMS+Push+Call, `RISK-002` SMS+Push+Email+Call, etc.).
     2. **Priority 2 — User Preferences:** Filter optional channels based on resolved Phase 1 preferences.
     3. **Priority 3 — Delivery & Engagement Optimisation:** Score remaining channels using per-user historical delivery & open/read rates stored in Redis/analytics read model (e.g., boost WhatsApp if user ignores Push).
     4. **Priority 4 — Cost Optimisation:** Prefer lower-cost channels (`In-App/Push ₹0` -> `Email ₹0.01-0.05` -> `SMS ₹0.15-0.25` -> `WhatsApp ₹0.30-0.80` -> `IVR ₹1.50-3.00`) and enforce per-user daily/monthly cost budgets for non-regulatory traffic.
3. **Multi-Channel Fan-Out & Saga Orchestration (Section A1.2C):**
   - Support simultaneous fan-out for multi-channel events (`RISK-001`, `TXNX-001`).
   - Implement Saga coordinator for critical escalation: e.g., `Push -> (30s timeout if undelivered) -> SMS -> (if fails) -> WhatsApp -> (if all fail) -> Manual Call / Escalation Queue`.
   - Maintain per-notification idempotency token before dispatch so channel/provider failover never double-sends (Appendix B).

---

### Workstream 2.2 — Delivery Providers, Circuit Breakers & Failover (Section A3.3, Appendix B)
1. **Unified `DeliveryProvider` Interface (`src/delivery/providers/`):**
   - Implement exact contract from Section A3.3:
     - `send(notification: PreparedNotification): Promise<DeliveryResult>`
     - `getStatus(externalId: string): Promise<DeliveryStatus>`
     - `validateRecipient(address: string): Promise<ValidationResult>`
     - `getQuota(): Promise<QuotaInfo>`
   - **Adapters (5+ channels):**
     - **SMS:** `MSG91Provider` (primary) + `TwilioProvider` (secondary failover) — with **final pre-dispatch TRAI DND check** right before `send()` (Lesson C3).
     - **Email:** `NodemailerEmailProvider` (Ethereal SMTP in dev/test, configurable SMTP in prod) with HTML + text fallback.
     - **Push:** `FCMProvider` (HTTP v1 API) + `APNSProvider` fallback stub.
     - **WhatsApp:** `WhatsAppCloudProvider` (client-side tier/rate limiter at 80 msg/s + template quality monitoring, Lesson C2).
     - **In-App:** `WebSocketInAppProvider` via `Socket.io` (Redis adapter for multi-instance fan-out) + persistent in-app inbox feed.
     - **IVR/Call & Webhook:** Lightweight adapters for `RISK-001`/`RISK-002` call escalation and B2B webhook callbacks.
2. **Provider Rate Limiting & Circuit Breaker (`src/delivery/circuit-breaker/`):**
   - Token-bucket / sliding-window provider rate limiters in Redis.
   - 3-state Circuit Breaker (`CLOSED`, `OPEN`, `HALF_OPEN`) per provider:
     - Configurable thresholds (e.g., `5` failures in `60s` or failure rate/latency breach -> `OPEN` for `60s` -> `HALF_OPEN` single probe -> `CLOSED` or re-`OPEN`).
     - Update Prometheus gauge `delivery_provider_circuit_state` (`0=CLOSED`, `1=HALF_OPEN`, `2=OPEN`) and trigger `ProviderCircuitOpen` alert.
     - Seamless automatic failover (`MSG91 -> Twilio`, `FCM -> APNS`, or non-critical `SMS -> WhatsApp` fallback) without duplicate delivery.
3. **Delivery Receipts (DLR) & Webhook Ingestion (`src/api/routes/webhooks`):**
   - Provider callback endpoints updating state `SENT -> DELIVERED | READ | BOUNCED | FAILED` in `notifications` + `notification_state_log`.
   - Mandatory HMAC/provider signature verification middleware on all webhook routes (Section A10.2).

---

### Workstream 2.3 — Exponential Backoff Retry Worker & Dead Letter Queue (Section A9, A13)
1. **Priority-Based Retry Strategy (`src/delivery/retry/`):**
   - Implement jittered exponential backoff:
     `retryDelay = min(baseDelay * 2^(attempt - 1) + randomJitter(0, 1000), maxDelay)`
     *(Spec Note A13: Correct 0/1-index off-by-one so Attempt 1 matches ~1–2s for HIGH; additionally enforce fast-failover for `CRITICAL` events before burning retry budget so `< 10s` SLA is respected).*
   - Priority retry policies:
     - `CRITICAL (1)`: max 10 retries, `500ms` base, `60s` max delay (with rapid primary->secondary failover on attempt 1–2)
     - `HIGH (2)`: max 5 retries, `1s` base, `5m` max delay
     - `MEDIUM (3)`: max 3 retries, `5s` base, `30m` max delay
     - `LOW (5)`: max 2 retries, `30s` base, `2h` max delay
   - **Retry Scheduler:** Redis Sorted Set (`ZADD retry:schedule <nextRetryEpochMs> <notificationId>`), polled by retry workers using atomic `ZRANGEBYSCORE` + `ZREM` (or Lua pop) to prevent multi-worker race conditions.
   - **Retry Budget Monitoring:** Track global/per-provider retry-to-send ratio to prevent retry storms during widespread outages.
2. **Dead Letter Queue (DLQ) Pipeline & Operations API:**
   - Move notifications exhausting `max_retries` (or permanent 4xx errors like invalid token/hard bounce) to `DLQ` status + insert into `dead_letter_queue` table + publish to `notification-dlq`.
   - Automated failure classifier: `TRANSIENT` | `PERMANENT` | `CONFIGURATION_ERROR`.
   - Protected Operations API (`ADMIN` / `OPERATOR` RBAC):
     - `GET /api/v1/dlq` (filterable by `reason`, `classification`, `channel`, `resolved`)
     - `POST /api/v1/dlq/:id/retry` (`ADMIN` only: re-enqueue with reset attempt budget)
     - `POST /api/v1/dlq/:id/discard` (`ADMIN` only: mark resolved with audit metadata).

---

### Workstream 2.4 — CQRS Real-Time & Batch Analytics Pipeline (Section A1.2B, A7, Appendix A)
1. **Event-Sourced Read Model (`src/analytics/`):**
   - Consume state transitions (`notification_state_log` / Kafka analytics consumer) into Redis real-time counters & HyperLogLog/sorted sets (`< 30s` lag) plus PostgreSQL materialised/hourly rollups for historical batch queries.
2. **All 8 Required Metrics (Section A7.2):**
   - Delivery Rate (per channel, event type, period)
   - Open/Read Rate (email opens, push/in-app reads)
   - Click-Through Rate (CTA/short-link tracking endpoint)
   - Time-to-Delivery (`P50`, `P95`, `P99` latency per channel & priority)
   - Failure Rate (broken down by failure reason & DLQ rate)
   - Opt-Out Rate (rolling 30-day per channel & event category)
   - Cost per Notification (in paisa/INR per channel & event type)
   - Frequency Cap Hit Rate (% of notifications capped & % of users hitting caps).
3. **Analytics APIs (Appendix A):**
   - `GET /api/v1/analytics/delivery-rates?period=7d&channel=all` (exact JSON contract from Appendix A pages 64–65: `summary`, `by_channel`, `by_priority`, `frequency_cap_hits`, `dnd_blocks`, `cost_summary`).
   - `GET /api/v1/analytics/channel-performance`
   - `GET /api/v1/analytics/opt-out-trends`
   - `GET /api/v1/analytics/costs`
   - Live WebSocket metrics stream (optional bonus readiness).

---

### Workstream 2.5 — Security Hardening & PII Privacy (Section A10)
1. **Authentication & RBAC (Section A10.1A):**
   - JWT authentication middleware with max `1 hour` access token TTL and **refresh token rotation** (stored hashed in Redis/PG with reuse detection).
   - Enforce RBAC across all routes for `ADMIN`, `OPERATOR`, and `SERVICE` roles.
2. **Input Validation & Sliding-Window Rate Limiting (Section A10.1B–C):**
   - Strict Zod schema enforcement (`no unknown keys`) on every endpoint.
   - Redis **sliding-window** rate limiter (Lua script using ZSET timestamps) per IP and per user:
     - Standard API calls: `100 req/min`
     - Webhook callbacks: `1000 req/min`
     - Preference updates: `10 req/min`
3. **PII Protection, Retention & GDPR Erasure (Section A10.2):**
   - **At-Rest Encryption:** AES-256-GCM column-level encryption for `users.phone_number` and `users.email` (with HMAC-SHA256 blind indexes for deterministic lookups).
   - **Log Masking:** Automatic redactor masking phones as `+91XXXX1234` and emails as `s***@domain.com` in all Pino/Winston logs.
   - **90-Day Data Retention Worker:** Scheduled job scrubbing `personalisation_data` and `rendered_content` older than 90 days while preserving anonymized metadata/metrics for compliance & analytics.
   - **GDPR Right-to-Erasure API:** `DELETE /api/v1/users/:userId/data` (or `POST /api/v1/users/:userId/anonymise`) — atomically anonymizes user PII, revokes preferences/tokens, and scrubs historical notification payloads while retaining non-PII regulatory audit counts.
4. **Infrastructure Security (Section A10.3):**
   - Enable PostgreSQL SSL connections, Redis `AUTH` + disabled dangerous commands (`FLUSHALL`, `FLUSHDB`, `KEYS`), non-root container execution, and secrets solely via env/Docker secrets.

---

### Workstream 2.6 — Three Pillars of Observability, Health & Graceful Shutdown (Section A11)
1. **Pillar 1 — Prometheus `/metrics` (Section A11.1):**
   - Expose all 9 required metrics via `prom-client`:
     - `notification_events_received_total` (`event_type`, `priority`)
     - `notification_delivery_total` (`channel`, `provider`, `status`)
     - `notification_delivery_latency_seconds` histogram (`channel`, `priority`)
     - `notification_frequency_cap_hits_total` (`cap_type`, `event_type`)
     - `notification_dnd_blocks_total` (`classification`)
     - `notification_dlq_depth` gauge
     - `notification_retry_total` (`attempt`, `provider`)
     - `kafka_consumer_lag` gauge (`topic`, `partition`, `consumer_group`)
     - `delivery_provider_circuit_state` gauge (`provider` -> `0|1|2`)
2. **Pillar 2 & 3 — Structured Logging & Distributed Tracing:**
   - JSON logger (Pino) emitting `timestamp` (ISO 8601), `level` (`WARN` prod / `INFO` staging / `DEBUG` dev), `message`, `correlation_id` (UUID v4), `service_name`, and masked context.
   - Propagate `correlation_id` end-to-end: API request -> Kafka headers -> RabbitMQ headers -> DB `notifications.correlation_id` -> delivery provider metadata/custom headers -> DLR webhooks.
3. **Alerting Rules (Section A11.2):**
   - Define Prometheus/Alertmanager rules + in-app threshold evaluator for all 7 required alerts: `HighDLQDepth`, `ProviderCircuitOpen`, `DeliveryLatencySpike`, `HighFailureRate`, `KafkaConsumerLag`, `FrequencyCapExhaustion`, and `DNDViolationDetected` (CRITICAL).
4. **Health Checks & Graceful Shutdown (Day 12):**
   - `GET /health` (deep check: Postgres, Redis, Kafka, RabbitMQ, provider readiness), `GET /health/live`, `GET /health/ready`.
   - `SIGTERM`/`SIGINT` handler: stop accepting HTTP/Kafka/RabbitMQ work, drain in-flight deliveries up to timeout, flush metrics/logs, commit offsets, close pools cleanly.

---

### Workstream 2.7 — Load Testing, Documentation & Assessment Readiness (Section A12, A13, Appendix A–B, E2)
1. **Load Testing & Query Optimisation (`tests/load/`, `docs/performance-benchmarks.md`):**
   - k6 / Artillery scripts covering:
     - Baseline: 2M/day equivalent sustained throughput (~24 msg/s)
     - Peak Load: 10x (~240 msg/s)
     - Market Crash Burst: 20x / high-concurrency critical + price alert burst verifying zero priority inversion (`CRITICAL` P99 `< 10s`).
   - Run `EXPLAIN ANALYZE` on the daily delivery rate query and verify partition pruning + BRIN/composite index usage (Section A12 Question 5).
2. **Architecture, API & Sequence Documentation:**
   - `docs/architecture.md` (C4 Context, Container, Component diagrams)
   - `docs/api-specification.yaml` (OpenAPI 3.0 + Swagger UI endpoint `/docs`)
   - `docs/database-schema.md` (ER diagram + partitioning & index guide)
   - `docs/sequence-diagrams/` (3 Mermaid diagrams required by Appendix B: Critical Margin Call Flow, Non-Critical Frequency-Capped Flow + Critical Race Handling, Provider Failover & Recovery Sequence)
   - `ARCHITECTURE.md`, `DEPLOYMENT.md`, `CHANGELOG.md`
3. **Assessment Deliverables in `README.md` (Sections A12 & A13):**
   - **Document Error Log** section in `README.md` documenting all 5 deliberate specification errors found in Part A (exact page/section, defect, impact, and implemented production fix).
   - **System Design Q&A** section/doc covering all 5 panel questions from Section A12 (Kafka rebalance, Margin Call E2E trace, 2M -> 20M scaling, Redis failure degradation, Daily delivery rate SQL + `EXPLAIN ANALYZE`).

---

## 4. Phase 2 Verification & Exit Criteria

Phase 2 is **complete and production-ready** only when all of the following pass:
1. **Provider & Failover Tests:** Integration tests prove all 5+ channel providers work under mock/sandbox mode; injecting 5 consecutive MSG91 503s opens the circuit breaker within threshold, routes traffic to Twilio without duplicate sends, probes in `HALF_OPEN` after 60s, and restores `CLOSED`.
2. **Retry & DLQ Tests:** Exhausting retries moves notifications to `dead_letter_queue` with accurate failure classification; DLQ APIs (`list`, `retry`, `discard`) enforce `ADMIN`/`OPERATOR` RBAC.
3. **Security & Compliance Tests:**
   - Unauthenticated/unauthorized requests return `401`/`403`; expired/reused refresh tokens are rejected.
   - Sliding-window rate limits return `429` at exact thresholds (`100/min`, `10/min` prefs, `1000/min` webhooks).
   - PII is encrypted in PostgreSQL (`phone_number`, `email`) and masked in JSON logs; GDPR erasure endpoint anonymizes user records; invalid webhook signatures return `401`.
4. **Observability & Analytics Verification:**
   - `/metrics` serves all 9 Prometheus metrics with accurate counts/histograms.
   - `GET /api/v1/analytics/delivery-rates` matches Appendix A contract and reconciles with `notification_state_log`.
   - `/health` reports live dependency status; graceful shutdown drains in-flight messages cleanly.
5. **Load & Benchmark Evidence:** k6/Artillery results + PostgreSQL `EXPLAIN ANALYZE` outputs recorded in `docs/performance-benchmarks.md`, confirming `CRITICAL` P99 latency `< 10s` under concurrent non-critical load.
6. **Repository & CI Verification:** Full Jest suite (unit + integration + e2e), ESLint, `tsc --noEmit`, and Docker Compose production build pass cleanly in GitHub Actions.
