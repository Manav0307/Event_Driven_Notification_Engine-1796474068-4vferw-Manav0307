# Part C — Phase 1 Execution Plan: Fintech Case-Study Hardening (WhatsApp Tiers, Backpressure, Feature Store & Zerodha 150K Load)

**Project:** Zetheta Wealth — Event-Driven Notification Engine (`BE-6B`, Project ID: `493556B`)  
**Source Basis:** `problem_description/03_Parts_AB_Summary_and_Part_C.txt` (Pages 33–42, Sections C1–C5)  
**Goal of Part C Phase 1:** Translate the real-world engineering lessons from **Zerodha Kite**, **Paytm Money**, **Robinhood**, and **Groww** into concrete production modules: WhatsApp tier/80-msg-s/template-quality rate management, load-shedding backpressure + margin-call human escalation, a sub-2ms Redis Feature Store driving Groww's 3-archetype `MKTX-004` routing simulation, and Zerodha's 150,000-order peak load simulation (with 20x spike testing).

---

## 0. Summary of Work Completed Before Part C

### Part A — Phases 1 & 2 (Core Engineering Architecture)
- **Foundation & Partitioned Persistence:** Strict TypeScript/Fastify backend, non-root [Dockerfile](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/Dockerfile), [docker-compose.yml](file:///c:/Users/Manav%20Motiramani/Desktop/Event_Driven_Notifications/docker-compose.yml) (PG 15, Redis 7, Confluent Kafka 7.5, RabbitMQ 3.12), monthly range-partitioned `notifications` (`PRIMARY KEY (id, created_at)`), `notification_state_log`, `dead_letter_queue`, encrypted PII (`users`), BRIN/GIN/partial/composite indexes, and 1,000-user seeds.
- **Event Pipeline, Templating & Compliance:** 25 financial events + strict `.strict()` Zod validators, Redis `SET NX EX` deduplication, idempotent Kafka topics (`notification-critical` vs `notification-events`), RabbitMQ priority queues, Handlebars templates across 5 locales (`en`, `hi`, `mr`, `ta`, `te`) with XSS/injection protection, 4-layer preference hierarchy, TRAI DND checks + `consent_records`, atomic Redis Lua frequency capping, and timezone-aware quiet hours.
- **Hybrid Delivery, Security & Observability:** Hybrid (`mock | hybrid | sandbox`) `DeliveryProvider` adapters (MSG91, Twilio, Nodemailer/Ethereal, FCM/APNS, WhatsApp Cloud, Socket.io, IVR, Webhook), 3-state circuit breakers, 4-factor channel scoring, Saga escalation, priority exponential-backoff retry worker + DLQ APIs, CQRS analytics, JWT (`1h` access TTL + refresh rotation) + RBAC, sliding-window rate limits, GDPR erasure, 90-day retention scrubber, Prometheus `/metrics`, alerting rules, and deep `/health` probes.

### Part B — Phases 1 & 2 (Simulation, Challenges, Resilience & Bonus Features)
- **Simulation Datasets & 5 Architecture Challenges:** Deterministic CSV generators (`data/simulation/samples/` committed + `data/simulation/full/` 100K+ gitignored), Market Crash burst isolation drill, Provider Outage `<30s` circuit trip + WhatsApp fallback, 90-day TRAI Compliance Audit JSON/CSV API, Notification Storm dedup metrics & incident report, and 5-language `REGX-005` emergency dispatcher.
- **Resilience, Business Impact & Bonus (+100 pts):** Failure-injection test suite (PG pool `503 Retry-After`, Redis outage fallback, Kafka `TransientError`, SMS `500` circuit trip), `BusinessImpactService` proving `<8%` opt-out, `<₹6L/mo` SMS cost, and `0` leaked DND violations, plus all 4 bonus features (A/B z-test significance, Preview API, `SendTimeOptimiser`, WebSocket dashboard `/dashboard`), OWASP security tests, `handlebars@4.7.10` security patch (`0` critical vulnerabilities), and **13 test suites (127 tests) passing**.

---

## 1. Prerequisites & Decisions Needed From User (Part C)

| Item | Purpose | Default if Unspecified |
| :--- | :--- | :--- |
| WhatsApp Tier Configuration | Section C2 models Tier 1 (1K/day) to Tier 4 (100K/day) + 80 msg/s | Make tier configurable via `WHATSAPP_BUSINESS_TIER=1\|2\|3\|4` in `.env` (default Tier 2: 10,000 unique users/day, 80 msg/s) |
| Zerodha 150K Load Test Execution | Section C1.4 specifies 150,000 simultaneous order executions (P95 < 5s) | Provide fast in-process/unit burst verification for `npm test` + full `tests/load/k6-zerodha-150k.js` script for local Docker runs |
| Groww Archetype Routing | Section C5.5 simulates `MKTX-004` across 3 user archetypes | Implement Redis Feature Store + automated simulation using `data/simulation/samples/user_profiles.csv` |

---

## 2. Workstreams & Production Implementation Tasks (Part C Phase 1)

### Workstream C1.1 — WhatsApp Rate Limiting, Tier Warm-Up & Template Quality Guard (`Section C2` — Paytm Money Case)
1. **`WhatsAppTierManager` (`src/delivery/providers/whatsappTierManager.ts`):**
   - Enforce client-side **80 messages/second** sliding-window limit in Redis before hitting Meta Graph API.
   - Track daily **unique recipient count** (`HyperLogLog` or Redis Set `wa:daily_users:{YYYY-MM-DD}`) against active tier ceiling (`Tier 1: 1,000`, `Tier 2: 10,000`, `Tier 3: 100,000`, `Tier 4: Unlimited`), plus configurable warm-up daily ramp cap for new business numbers.
   - Track **per-template quality metrics** (`delivered`, `read`, `blocked_or_spam`) and expose `getTemplateQualityScore(templateName)` (`GREEN | YELLOW | RED`).
2. **Automatic Throttle / Quality-Downgrade Fallback:**
   - Integrate `WhatsAppTierManager` into `WhatsAppCloudProvider` & `DeliveryOrchestrator`: if WhatsApp tier capacity is reached or template quality drops to `RED`, emit a `WhatsAppThrottled` warning and automatically reroute non-mandatory WhatsApp notifications to `sms` or `push`.

---

### Workstream C1.2 — Load-Shedding Backpressure & Margin-Call Human Escalation (`Section C4` — Robinhood Case)
1. **`BackpressureController` (`src/notifications/engine/backpressure.ts`):**
   - Monitor active queue depth / in-flight pressure (`queuedCount`, `dbPoolWaiting`, `kafkaLag`).
   - Under overload thresholds (e.g., `loadLevel = ELEVATED | CRITICAL_OVERLOAD`):
     - Shed **`LOW` (`priority=5`)** notifications first (deferring to digest / `LOAD_SHED` status).
     - Shed non-mandatory **`MEDIUM` (`priority=3`)** under extreme overload.
     - **Never shed `CRITICAL` (`priority=1`) or SEBI-mandatory `HIGH` (`priority=2`)** notifications (preventing head-of-line blocking / Robinhood failure mode).
2. **Critical Margin-Call Human Escalation Queue (`Section C4.3`):**
   - When a `CRITICAL` margin call (`RISK-001`, `RISK-002`) exhausts automated channels (`push`, `sms`, `whatsapp`, `ivr_call`), insert an entry into a `manual_escalation_queue` (DB table or Redis list + critical ops alert) so brokerage risk desks can place manual calls before liquidation.

---

### Workstream C1.3 — Redis Feature Store & Groww 3-Archetype Routing Simulation (`Section C5`)
1. **`UserFeatureStore` (`src/preferences/featureStore.ts`):**
   - Store per-user feature vectors in Redis (`fs:user:{userId}`, `< 2ms` lookup at routing time) containing:
     - `activity_7d_sessions` (e.g., 15/day for active traders vs 0 for dormant)
     - `channel_engagement`: `{ push, email, whatsapp, sms, in_app }` open/click weights
     - `preferred_hours`: top engagement hours
     - `product_affinity`: `{ equities, mutual_funds, derivatives }`
     - `risk_tolerance`: `'conservative' | 'moderate' | 'aggressive'`
     - `days_since_last_login`: integer
   - Provide incremental real-time updates (`recordUserAction(userId, channel, action)`) and batch hydration from `user_profiles.csv`.
2. **Groww Scoring Integration & `MKTX-004` 3-Archetype Simulation (`Section C5.5`):**
   - Integrate `UserFeatureStore` into `ChannelRoutingEngine` (`src/notifications/routing/channelScoringEngine.ts`):
     - **Active Trader** (`activity_7d_sessions >= 10/day`, high push engagement): routes `MKTX-004` to **`push`** (+ `in_app`).
     - **Passive SIP Investor** (`product_affinity.mutual_funds > equities`, conservative, low push): routes `MKTX-004` to **`email` (weekly digest)**.
     - **Dormant User** (`days_since_last_login >= 30`): boosts **`whatsapp`** re-engagement score above `push`/`email` (subject to WhatsApp consent).
   - Document exact scoring formula and weights in `docs/case-studies/groww-personalisation-scoring.md`.

---

### Workstream C1.4 — Zerodha 150K Peak Order Execution & 20x Load Profiles (`Sections C1.4` & `C4.3`)
1. **Zerodha Peak Burst Simulation (`src/simulation/challenges/zerodhaPeakOrderDrill.ts` & `tests/load/k6-zerodha-150k.js`):**
   - Model & test **150,000 simultaneous order executions (`TXNX-001` / `TXNX-002`)** across `notification-events` partitioned across 12+ partitions, with client-side notification deduplication and P95 `< 5 seconds` delivery SLA.
   - Include a **20x peak stress profile** (`Section C4.3`: *"Load test at 20x expected peak, not just 2-3x"*) in k6 and document throughput/scaling calculations in `docs/case-studies/zerodha-peak-load.md`.

---

## 3. Part C Phase 1 Exit Criteria

1. `WhatsAppTierManager` enforces `80 msg/s` + daily Tier limits + template quality downgrades, triggering automatic fallback to SMS/Push in integration tests.
2. `BackpressureController` sheds `LOW` (`priority=5`) notifications under overload while preserving `100%` of `CRITICAL` (`priority=1`) alerts and escalating exhausted margin calls to manual call queue.
3. `UserFeatureStore` + `ChannelRoutingEngine` deterministically route `MKTX-004` to `push` (Active Trader), `email` digest (Passive SIP Investor), and `whatsapp` (Dormant 30-day User) across `user_profiles.csv` archetypes.
4. Zerodha 150K burst simulation & k6 20x load scripts pass validation, and `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` succeed with zero errors.
