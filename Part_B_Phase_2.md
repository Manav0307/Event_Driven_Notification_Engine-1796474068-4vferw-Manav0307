# Part B — Phase 2 Execution Plan: Failure-Injection Resilience, Business Impact Proof, Bonus Features (+100 pts) & Scorecard

**Project:** Event-Driven Notification Engine with Multi-Channel Delivery (`BE-6B`, Project ID: `493556B`)  
**Source Basis:** `problem_description/02_Part_A_Summary_and_Part_B.txt` (Pages 26–32, Sections B1.3, B3.1–B3.4)  
**Goal of Part B Phase 2:** Implement and prove all **Operational Resilience** failure-injection drills (200 pts), quantify **Business Impact** against WealthBridge crisis targets (200 pts), deliver all **4 Bonus Challenges** (+100 bonus pts: A/B significance testing, Notification Preview API, Send-Time Optimisation, Live WebSocket Metrics Dashboard), run security/performance audits, and compile the final **Simulation Scorecard**.

---

## 0. Summary of Work Completed Before Part B Phase 2

### Part A — Phase 1 & Phase 2 (Completed & Verified: 109 Tests Passing)
- **Infrastructure & Partitioned Data Store:** Strict TypeScript/Fastify backend, non-root [Dockerfile](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/Dockerfile), [docker-compose.yml](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/docker-compose.yml) (PG 15, Redis 7, Confluent Kafka 7.5, RabbitMQ 3.12), monthly partitioned `notifications` (`PRIMARY KEY (id, created_at)`), `notification_state_log`, `dead_letter_queue`, encrypted PII (`users`), BRIN/GIN/partial indexes, and 1,000-user seeds.
- **Core Notification Pipeline:** 25-event taxonomy + strict Zod validators, Redis `SET NX EX` deduplication, idempotent Kafka topics (`notification-critical` vs `notification-events`), RabbitMQ priority queues, Handlebars personalisation + 5 locales (`en/hi/mr/ta/te`), 4-layer preference hierarchy, TRAI DND & consent ledger, Redis Lua frequency caps, and timezone quiet hours.
- **Delivery, Resilience, Security & Observability:** Hybrid (`mock | hybrid | sandbox`) `DeliveryProvider` adapters (MSG91, Twilio, Nodemailer/Ethereal, FCM/APNS, WhatsApp Cloud, Socket.io, IVR, Webhook), 3-state circuit breakers, 4-factor channel scoring, Saga escalation, priority exponential-backoff retry worker + DLQ APIs, CQRS analytics, JWT/RBAC + refresh rotation, sliding-window rate limiting, signed webhooks, GDPR erasure, 90-day scrubber, Prometheus `/metrics`, alerting, deep `/health`, C4/sequence diagrams, and k6 load scripts.

### Part B — Phase 1 (Planned Prerequisite for This Phase)
- **Simulation Datasets (`Section B4.1` & `B1.2`):** Streaming generators + validation for `notification_events.csv` (100K+ rows), `user_profiles.csv` (10K+ rows), `delivery_failures.csv` (5K+ rows), `user_complaints.csv` (2K+ rows), and legacy crisis dumps.
- **5 Architecture Challenge Drills (`Section B2`):** Market Crash burst isolation, MSG91 outage `<30s` circuit failover + WhatsApp fallback, 90-day TRAI Compliance Audit API, 500-event Notification Storm deduplication + incident report, and 5-language `REGX-005` RBI emergency cohort dispatch.

---

## 1. Prerequisites & Decisions Needed From User

| Item | Purpose | Default if Unspecified |
| :--- | :--- | :--- |
| Bonus Challenges Scope | Section B3.4 offers 4 bonus challenges (+25 pts each = +100 pts) | Implement **all 4** bonus features |
| Security Scan Tooling | Section B3.1 checks OWASP Top 10 / dependency vulnerabilities | Run `npm audit` + static security checks + automated OWASP test cases |
| Live Dashboard Access | Bonus #4 builds a real-time WebSocket metrics dashboard | Serve static dashboard UI at `GET /dashboard` connected to Socket.io `/metrics-stream` |

---

## 2. Workstreams & Production Implementation Tasks (Part B Phase 2)

### Workstream B2.1 — Operational Resilience Failure-Injection Suite (`Section B3.2` — 200 Points)
Build deterministic chaos/failure-injection integration tests (`tests/integration/resilience/`) plus production resilience hardening:

1. **Database Connection Pool Exhaustion (50 pts):**
   - Configure explicit Knex `acquireConnectionTimeout` + circuit/shedding guard for non-critical DB writes.
   - Add graceful backpressure: when PG pool is exhausted, critical API routes return structured `503 Service Unavailable` with `Retry-After` rather than hanging indefinitely or crashing the Node.js event loop, while Kafka consumers pause/nack without committing offsets.
   - Test: simulate pool timeout/exhaustion and verify zero unhandled rejections and clean recovery once connections free up.

2. **Redis Unavailability (50 pts):**
   - Verify & test live mid-flight Redis disconnect across all 4 Redis consumers:
     - `FrequencyCapService`: falls back to bounded in-memory sliding bucket for `LOW`/`MEDIUM` and fails-open with audit log for `CRITICAL`/`Regulatory`.
     - `EventDeduplicator`: fails open with warning log (preventing missed alerts) while DB unique/state constraints protect integrity.
     - `PreferenceService`: falls back cleanly to PostgreSQL.
     - `SlidingWindowRateLimiter`: falls back to bounded in-memory sliding window.
   - Document fail-open vs fail-closed trade-offs in `docs/resilience-playbook.md`.

3. **Kafka Broker Failure (50 pts):**
   - Verify & test mid-batch broker disconnect / consumer rebalance:
     - Idempotent producer retries transient broker errors (`acks: -1`).
     - Consumers commit offsets **only after** durable DB persistence (`autoCommit: false`), guaranteeing zero in-flight message loss and safe idempotent replay when Kafka reconnects.

4. **SMS Provider Returning `500` Errors (50 pts):**
   - Chaos test injecting HTTP `500`/`503` responses from `MSG91`: verify `ProviderCircuitBreaker` transitions `CLOSED -> OPEN` within threshold, triggers `ProviderCircuitOpen` alert, fails over to `Twilio` (and WhatsApp for non-critical traffic), and recovers cleanly via `HALF_OPEN`.

---

### Workstream B2.2 — Business Impact Quantification & WealthBridge KPI Proof (`Section B1.3` & `B3.3` — 200 Points)
1. **Business Impact Analyzer (`src/analytics/businessImpactService.ts` + `GET /api/v1/analytics/business-impact`):**
   - Computes side-by-side comparison of **WealthBridge Legacy Baseline** vs **New Engine Metrics** using simulated dataset replays and live DB/Redis metrics:
     - **Opt-Out Rate (80 pts):** Quantifies reduction from `23.4%` baseline to `< 8%` by eliminating `too_many_notifications` (frequency capping), `wrong_time` (quiet hours), and `irrelevant_content` (preferences + localisation) observed in `user_complaints.csv`.
     - **Cost Reduction (60 pts):** Quantifies monthly SMS spend drop from `₹18.3 lakh` to `< ₹6 lakh` via `ChannelRoutingEngine` shifting non-critical/promotional traffic to `In-App/Push (₹0)` and `Email (₹0.02–0.05)` instead of `SMS (₹0.18–0.24)`.
     - **Zero DND Violations (60 pts):** Replays all 12,847 legacy DND violation scenarios through `DndComplianceService` and proves `0` promotional DND violations while delivering `100%` of transactional/SEBI-mandatory alerts.
     - **Critical Latency & Delivery Rate:** Demonstrates `< 10s` P99 latency (vs `47s` baseline) and `> 99.5%` critical delivery (vs `81.3%` baseline).
2. **Deliverable Report:** Generate `docs/business-impact-report.md` summarizing the quantified ROI and KPI attainment table.

---

### Workstream B2.3 — All 4 Bonus Challenges (`Section B3.4` — +100 Bonus Points)

1. **Bonus 1 (+25 pts) — Template A/B Testing with Statistical Significance:**
   - Track per-template-version (`template_id`, `template_version`) impressions/deliveries, opens/reads, and click-throughs in `AnalyticsService`.
   - Implement two-proportion **z-test & two-tailed p-value calculator** (`src/analytics/abTestingService.ts`) determining whether variant `v2` vs `v1` is statistically significant (`confidence >= 95%`, `p < 0.05`, minimum sample check).
   - Expose `GET /api/v1/analytics/ab-tests?event_type=TXNX-001`.

2. **Bonus 2 (+25 pts) — Notification Preview API:**
   - Implement `POST /api/v1/notifications/preview` (Zod-validated): accepts `{ event_type, user_id (or locale/timezone), channels, payload }` and renders exact personalised previews across `sms` (with 160-char count & truncation check), `email` (subject + HTML + text), `push`, `whatsapp`, and `in_app` **without** persisting or dispatching any notification.

3. **Bonus 3 (+25 pts) — Intelligent Send-Time Optimisation (STO):**
   - Implement `SendTimeOptimiser` (`src/notifications/routing/sendTimeOptimiser.ts`):
     - Records user open/read timestamps by local hour-of-day (`0–23`) in Redis hash `sto:user:{userId}:hours` (and DB fallback).
     - Computes each user's highest-engagement active hour outside quiet hours (falling back to segment peak hours e.g. `09:30` / `19:00 IST` for cold-start users).
     - Schedules non-critical `LOW`/`MEDIUM` advisory/promotional events (`SIPX-004`, `MKTX-005`) at optimal send time while `CRITICAL`/`HIGH` events always dispatch immediately.

4. **Bonus 4 (+25 pts) — Real-Time WebSocket Metrics Dashboard:**
   - Add Socket.io `/metrics-stream` namespace emitting live KPI snapshots every 2 seconds (throughput/sec, delivery rate, P99 critical latency, DLQ depth, circuit breaker states, frequency-cap & DND block counts).
   - Serve an interactive standalone dashboard page at `GET /dashboard` (clean HTML/CSS/vanilla JS using Socket.io client) displaying live counters, channel rates, circuit breaker badges, and recent alerts.

---

### Workstream B2.4 — Security Audit, Scalability Verification & Final Simulation Scorecard (`Section B3.1–B3.4`)
1. **OWASP Top 10 & Vulnerability Checks:**
   - Run `npm audit` and verify zero critical vulnerabilities in production dependencies; add automated OWASP security tests (SQL injection parameterization, XSS email escaping, Handlebars template injection, JWT tampering, RBAC privilege escalation, rate-limit bypass attempts).
2. **Scorecard Deliverable (`docs/Part_B_Scorecard.md`):**
   - Complete mapping of all **700 core points** (`300` Architecture + `200` Operational Resilience + `200` Business Impact) and **100 bonus points** to exact implementation files, passing tests, and benchmark outputs.

---

## 3. Part B Phase 2 Exit Criteria

1. All 4 Operational Resilience failure-injection tests pass (`DB pool exhaustion`, `Redis down`, `Kafka broker disconnect`, `SMS 500s circuit breaker`).
2. `BusinessImpactService` + legacy DND replay test proves `0` DND violations across 12,847 historical violation records, `< 8%` projected opt-out rate, and `> 65%` SMS cost reduction.
3. All 4 Bonus Challenges work end-to-end with dedicated Jest tests:
   - `GET /api/v1/analytics/ab-tests` returns z-score, p-value, and winner significance
   - `POST /api/v1/notifications/preview` returns exact multi-channel previews in all 5 locales
   - `SendTimeOptimiser` schedules `LOW`/`MEDIUM` events to peak user engagement hours outside quiet hours
   - `GET /dashboard` + `/metrics-stream` WebSocket streams live JSON telemetry.
4. `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` pass with zero errors.
