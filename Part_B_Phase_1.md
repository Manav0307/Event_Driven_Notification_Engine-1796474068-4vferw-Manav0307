# Part B — Phase 1 Execution Plan: Simulation Datasets, Replay Pipeline & The 5 Architecture Challenge Drills

**Project:** Event-Driven Notification Engine with Multi-Channel Delivery (`BE-6B`, Project ID: `493556B`)  
**Source Basis:** `problem_description/02_Part_A_Summary_and_Part_B.txt` (Pages 26–32, Sections B1, B2.1–B2.5, B4)  
**Goal of Part B Phase 1:** Build the realistic simulation dataset generators (`notification_events.csv`, `user_profiles.csv`, `delivery_failures.csv`, `user_complaints.csv`, plus legacy crisis dumps), create a replay/ingestion harness, and implement + prove all **5 Architecture Challenge Drills** (Market Crash, Provider Outage, TRAI Compliance Audit, Notification Storm, and 5-Language RBI Emergency Notice).

---

## 0. Summary of Work Completed Before Part B (Part A — Phases 1 & 2)

All foundational engineering specifications from Part A are already built, verified, and passing **8 test suites (109 tests)**, strict TypeScript (`tsc --noEmit`), ESLint (0 errors/warnings), and production build (`tsc`):

### Part A — Phase 1 (Core Pipeline, Persistence, Templating & Compliance)
- **Scaffolding & Infrastructure:** Exact Section E2 directory structure, [.zetheta-project.json](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/.zetheta-project.json), strict [tsconfig.json](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/tsconfig.json), GitHub Actions CI ([ci.yml](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/.github/workflows/ci.yml)), non-root multi-stage [Dockerfile](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/Dockerfile), and [docker-compose.yml](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/docker-compose.yml) (PostgreSQL 15, Redis 7 with `AUTH` & dangerous commands disabled, Confluent Kafka 7.5 + Zookeeper, RabbitMQ 3.12).
- **Database Layer ([202612040001_initial_schema.ts](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/database/migrations/202612040001_initial_schema.ts)):** Monthly range-partitioned `notifications` (`PRIMARY KEY (id, created_at)`), `notification_state_log` (immutable event-sourcing log), `dead_letter_queue` (composite FK), `users` (AES-256-GCM encrypted PII + HMAC blind indexes), `user_preferences`, `templates`, `delivery_providers`, `dnd_registry`, `consent_records`, BRIN/GIN/partial/composite indexes, and 1,000-user [seed.ts](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/database/seeds/seed.ts).
- **Event Taxonomy & Ingestion:** All 25 financial events (`TXNX`, `RISK`, `SIPX`, `MKTX`, `REGX`) in [taxonomy.yaml](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/events/taxonomy.yaml), strict `.strict()` Zod validation ([event.validator.ts](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/events/validators/event.validator.ts)), Redis `SET NX EX` deduplication ([deduplication.ts](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/events/deduplication.ts)), idempotent Kafka producer + manual-commit consumer groups for `notification-critical` vs `notification-events` ([kafkaClient.ts](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/events/kafka/kafkaClient.ts)), RabbitMQ priority queues ([rabbitmqPublisher.ts](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/notifications/routing/rabbitmqPublisher.ts)), state machine ([stateMachine.ts](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/notifications/state-machine/stateMachine.ts)), and [enrichmentPipeline.ts](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/notifications/engine/enrichmentPipeline.ts).
- **Templating, Preferences & Compliance:** Handlebars engine with custom Indian currency/date/SMS-160-char helpers, XSS/injection sanitisation, and 5 locales (`en`, `hi`, `mr`, `ta`, `te`) in [templateEngine.ts](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/templates/engine/templateEngine.ts); 4-layer preference hierarchy with Redis caching ([preferenceService.ts](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/preferences/preferenceService.ts)); TRAI DND classification & consent checks ([dndService.ts](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/compliance/dnd/dndService.ts)); atomic Redis Lua frequency capping with degraded in-memory fallback ([frequencyCapService.ts](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/compliance/frequency-cap/frequencyCapService.ts)); and timezone-aware quiet hours ([quietHoursService.ts](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/compliance/quiet-hours/quietHoursService.ts)).

### Part A — Phase 2 (Multi-Channel Delivery, Resilience, Analytics, Security & Observability)
- **Hybrid Delivery Providers ([providerRegistry.ts](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/delivery/providers/providerRegistry.ts)):** Unified `DeliveryProvider` adapters for MSG91, Twilio, Nodemailer/Ethereal, FCM/APNS, WhatsApp Cloud API (80 msg/s quota ceiling), Socket.io In-App, IVR, and Webhook with per-provider `mock | hybrid | sandbox` mode resolution.
- **Resilience, Routing & Retry/DLQ:** 3-state `ProviderCircuitBreaker` ([circuitBreaker.ts](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/delivery/circuit-breaker/circuitBreaker.ts)), 4-factor `ChannelRoutingEngine` ([channelScoringEngine.ts](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/notifications/routing/channelScoringEngine.ts)), `DeliveryOrchestrator` with idempotency locks, pre-dispatch DND guard, failover & Saga escalation ([deliveryOrchestrator.ts](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/delivery/deliveryOrchestrator.ts)), and priority exponential-backoff `RetryAndDlqService` + DLQ APIs ([retryService.ts](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/delivery/retry/retryService.ts)).
- **CQRS Analytics, Security & Observability:** [analyticsService.ts](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/analytics/analyticsService.ts) (`delivery-rates`, `channel-performance`, `opt-out-trends`, `costs`), JWT (`1h` access TTL + refresh rotation) & RBAC ([authMiddleware.ts](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/api/middleware/authMiddleware.ts)), sliding-window Redis rate limiter ([rateLimiter.ts](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/api/middleware/rateLimiter.ts)), signed DLR webhooks ([webhookAuth.ts](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/api/middleware/webhookAuth.ts)), GDPR erasure & 90-day retention scrubber ([privacyService.ts](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/compliance/privacyService.ts)), Prometheus `/metrics` (9 metrics in [metrics.ts](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/observability/metrics.ts)), threshold alerting ([alerting.ts](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/src/observability/alerting.ts)), deep `/health` probes, C4/sequence diagrams, k6 load scenarios, and Section A13 `Document Error Log` in [README.md](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/README.md).

---

## 1. Prerequisites & Decisions Needed From User (Part B)

| Item | Purpose | Default if Unspecified |
| :--- | :--- | :--- |
| Simulation Narrative Name | Section B allows WealthBridge ("NOTIFY OR DIE") or a custom simulation | Keep **WealthBridge** (matches Phase 1 templates & seed data) |
| Generated CSV Location & Git Policy | 100K+ row CSVs can be ~20–30 MB | Store generator scripts in `src/simulation/` + output to `data/simulation/` (add large CSVs or configurable `--rows` flag for fast CI + full local generation) |
| Live Docker Availability | Needed for real Postgres `EXPLAIN ANALYZE`, Redis, Kafka & RabbitMQ challenge drills | Build both live-Docker runner scripts and deterministic automated Jest integration drills |

---

## 2. Workstreams & Production Implementation Tasks (Part B Phase 1)

### Workstream B1.1 — Simulated Datasets Generator & Ingestion Harness (`Section B1.2` & `Section B4.1`)
1. **Deterministic Streaming CSV Generator (`src/simulation/datasetGenerator.ts` + npm script `generate:datasets`):**
   - Uses seeded PRNG so generated distributions are exact and reproducible, streaming directly to disk (`fs.createWriteStream`) with low memory overhead:
     - **Dataset 1 — `notification_events.csv` (Minimum 100,000 rows; optional `--crisis` 500,000 rows):**
       - Columns: `event_id, event_type, user_id, timestamp, priority, source_system, payload, channel_preference`.
       - Category mix: **40% `TXNX`**, **20% `RISK`**, **15% `SIPX`**, **15% `MKTX`**, **10% `REGX`**.
       - Time distribution (IST): **80%** market hours (`09:15–15:30 IST`), **10%** pre-market, **10%** post-market.
     - **Dataset 2 — `user_profiles.csv` (Minimum 10,000 rows):**
       - Columns: `user_id, name, phone, email, language, timezone, dnd_status, dnd_categories, account_type, risk_profile, notification_preferences, quiet_hours_start, quiet_hours_end, created_at`.
       - DND split: **30% `registered`**, **70% `not_registered`**.
       - Language split: **20% `en`**, **42% `hi`**, **18% `mr`**, **12% `ta`**, **8% `te`**.
       - Account types (`basic`, `premium`, `HNI`), risk profiles (`conservative`, `moderate`, `aggressive`), valid JSON preferences, and minimum 6-hour quiet windows.
     - **Dataset 3 — `delivery_failures.csv` (Minimum 5,000 rows):**
       - Columns: `notification_id, channel, provider, failure_code, failure_reason, retry_count, final_status, timestamp`.
       - Failure distribution: **35% `invalid_recipient`**, **20% `provider_timeout`**, **15% `rate_limited`**, **10% `network_error`**, **8% `invalid_template`**, **7% `dnd_blocked`**, **5% `expired_token`**.
     - **Dataset 4 — `user_complaints.csv` (Minimum 2,000 rows; optional `--crisis` 15,000 rows):**
       - Columns: `complaint_id, user_id, complaint_type, channel, event_type, description, timestamp, resolved`.
       - Complaint distribution: **35% `too_many_notifications`**, **25% `wrong_time`**, **20% `irrelevant_content`**, **12% `wrong_channel`**, **8% `missing_critical_notification`**.
     - **Legacy Crisis Reference Dumps (`Section B1.2`):**
       - `dnd_violations_legacy.csv` (12,847 historical baseline violations with root cause tags for before/after comparison).
       - `delivery_performance_legacy.csv` (90-day per-provider baseline latency, failure rate, and cost dump).
2. **Dataset Validation & Replay Loader (`src/simulation/datasetLoader.ts`):**
   - Validates generated CSV distributions within tight statistical tolerances (`±1%`) and streams `user_profiles.csv` + `notification_events.csv` batches into PostgreSQL/pipeline.

---

### Workstream B1.2 — Architecture Challenge Drills (`Section B2.1–B2.5`)

1. **Challenge 1 — The Market Crash Scenario (`Section B2.1`):**
   - **Scenario:** Nifty drops 8% in 30 minutes -> **450,000 price alerts (`MKTX-001`) + 28,000 margin calls (`RISK-001`) + 3,200 square-offs (`RISK-003`)**.
   - **Implementation:**
     - Add k6 scenario `market_crash_sim` + `src/simulation/challenges/marketCrashDrill.ts` demonstrating topic isolation (`notification-critical` dedicated workers vs `notification-events`), RabbitMQ priority separation (`priority=10` vs `priority=7/4`), backpressure/load-shedding for `LOW`/`MEDIUM` bursts, `< 10s` P99 critical delivery, zero message loss, and zero DND/quiet-hours violations on non-critical traffic.
     - Document burst architecture in `docs/challenges/challenge-1-market-crash.md`.

2. **Challenge 2 — The Provider Outage (`Section B2.2`):**
   - **Scenario:** `MSG91` goes down at 10:15 AM with 35,000 SMS queued.
   - **Implementation:**
     - Enhance `DeliveryOrchestrator` so when **all** SMS providers' circuits are `OPEN` (or MSG91 fails and Twilio is unavailable/throttled), **non-critical** SMS automatically reroutes to `whatsapp` / `push` fallback while critical SMS fails over `MSG91 -> Twilio`.
     - Tune `ProviderCircuitBreaker` default detection window (`5` failures or `<= 30s` health-probe detection) and add an active provider health-check poller (`src/delivery/providers/healthMonitor.ts`).
     - Build automated drill (`tests/integration/challenges/providerOutage.test.ts`) proving: outage detected `< 30s`, failover to `Twilio` with **zero duplicates**, non-critical SMS fallback to WhatsApp, `ProviderCircuitOpen` alert emitted, and `MSG91` recovery via `HALF_OPEN -> CLOSED` without double-sending.

3. **Challenge 3 — The Compliance Audit (`Section B2.3`):**
   - **Scenario:** TRAI auditors demand 90-day SMS DND proof, promotional consent records, SEBI margin-call timelines, and full state history per notification ID.
   - **Implementation:**
     - Build **`ComplianceAuditService`** (`src/compliance/auditService.ts`) & RBAC-protected endpoints (`ADMIN` / `OPERATOR`):
       - `GET /api/v1/compliance/audit-report?days=90&format=json|csv` — returns every SMS dispatched in window with `dnd_checked`, `dnd_check_timestamp`, `dnd_result`, `classification`, promotional user consent proof (`consent_records`), and SEBI margin-call latency compliance (`delivered_at - created_at <= 10s`).
       - Verify `GET /api/v1/notifications/:notificationId` returns complete `state_history` + compliance snapshot.

4. **Challenge 4 — The Notification Storm (`Section B2.4`):**
   - **Scenario:** Market feed bug sends 500 duplicate `MKTX-001` events for the same stock in 10 seconds (500 × 150,000 watchers = 75M potential notifications).
   - **Implementation:**
     - Enhance `EventDeduplicator` (`src/events/deduplication.ts`) to emit Prometheus counters (`notification_events_deduplicated_total`) + track storm metrics (`events_received`, `events_deduplicated`, `events_passed_through`) in Redis.
     - Add **Deduplication Incident Report** endpoint & service (`GET /api/v1/analytics/dedup-incidents` + `generateStormIncidentReport()`), automatically flagging bursts where deduplication rate exceeds threshold and detailing duplicate `(event_type + source_entity_id + timestamp_window)` patterns.
     - Document exact Redis keys (`dedup:evt:*`), atomic `SET NX EX` semantics, and why it prevents both duplicate sends and missed legitimate events in `docs/challenges/challenge-4-notification-storm.md`.

5. **Challenge 5 — The Multi-Language Emergency (`Section B2.5`):**
   - **Scenario:** Tuesday 2:30 PM RBI emergency policy notice (`REGX-005`) to **4.2M users in 4 hours** (`292 msg/sec` sustained) across 5 languages (`42% hi, 18% mr, 12% ta, 8% te, 20% en`) and 5 channels, prioritizing users with active margin positions.
   - **Implementation:**
     - Complete **full `REGX-005` (and remaining missing event) translations** across `hi.json`, `mr.json`, `ta.json`, and `te.json` so 100% of `REGX-005` emergency copy renders natively in all 5 languages (not falling back to English!).
     - Add **`BatchEmergencyDispatcher`** (`src/notifications/engine/emergencyDispatcher.ts`) supporting segmented cohort priority (active margin-position users dispatched first with `priority=2` ahead of general users), respectful frequency-cap/quiet-hours scheduling, and **per-language delivery tracking** (`by_language` breakdown in `AnalyticsService`).
     - Document throughput calculations (`4,200,000 / 14,400s = 291.67 ~ 292/sec`) and scaling architecture in `docs/challenges/challenge-5-multilang-emergency.md`.

---

## 3. Part B Phase 1 Exit Criteria

1. `npm run generate:datasets` produces all 4 Section B4.1 CSVs (`100,000+`, `10,000+`, `5,000+`, `2,000+` rows) + legacy crisis dumps, verified by automated distribution tests (`±1%` tolerance).
2. Automated Jest suites prove all 5 Architecture Challenges:
   - Market Crash priority isolation & zero non-critical DND/quiet violations
   - Provider Outage `< 30s` circuit trip, Twilio failover, WhatsApp non-critical fallback, zero double-sends
   - Compliance Audit API returning 90-day DND check timestamps, consent records, and SEBI latency proof
   - Notification Storm deduplicating 500 identical events to 1 pass-through + generating automated incident report
   - 5-language `REGX-005` emergency dispatch prioritizing margin-position users and reporting per-language delivery rates (`en/hi/mr/ta/te`).
3. `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` pass with zero errors.
