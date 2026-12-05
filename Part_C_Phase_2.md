# Part C — Phase 2 Execution Plan: Slack Two-Phase Qualification, Notification Budget, Suppressed Ledger & Anti-Pattern Audit

**Project:** Zetheta Wealth — Event-Driven Notification Engine (`BE-6B`, Project ID: `493556B`)  
**Source Basis:** `problem_description/03_Parts_AB_Summary_and_Part_C.txt` (Pages 33–42, Sections C3, C6, C7)  
**Goal of Part C Phase 2:** Implement **Slack's two-phase qualification vs. delivery architecture**, the **Notification Budget** model with graceful digest conversion, a **Suppressed-Notification Ledger** & template governance (`Section C3/C6`), and the **Fintech Comparative Analysis + 8 Anti-Pattern Verification Suite** (`Section C7`).

---

## 0. Summary of Work Completed Before Part C Phase 2

### Part A — Phases 1 & 2 (Core System)
- Partitioned PostgreSQL 15 schema, 25 financial events + strict Zod validators, Kafka (`notification-critical` / `notification-events`), RabbitMQ priority queues + DLX, Redis `SET NX EX` deduplication, 5-locale Handlebars engine, 4-layer preferences, TRAI DND & consent ledger, Redis Lua frequency capping, quiet hours, hybrid `DeliveryProvider` adapters, 3-state circuit breakers, priority retry worker + DLQ APIs, CQRS analytics, JWT/RBAC, sliding-window rate limits, GDPR erasure, Prometheus `/metrics`, alerting rules, and deep `/health` probes.

### Part B — Phases 1 & 2 (Simulation, Challenges, Resilience & Bonus Features)
- Sample & 100K+ local simulation CSVs, all 5 Architecture Challenge solutions (`Market Crash`, `Provider Outage`, `90-day TRAI Compliance Audit`, `Notification Storm`, `5-Language Emergency`), 4 Operational Resilience failure-injection tests (`DB pool 503`, `Redis outage`, `Kafka broker disconnect`, `SMS 500s`), `BusinessImpactService`, all 4 bonus features (`A/B z-test`, `Preview API`, `SendTimeOptimiser`, `WebSocket /dashboard`), OWASP tests, and `Part_B_Scorecard.md` (127 passing tests).

### Part C — Phase 1 (Planned Prerequisite for This Phase)
- `WhatsAppTierManager` (`80 msg/s`, Tier 1–4 daily caps, warm-up & quality downgrades with SMS/Push fallback), `BackpressureController` (`LOW`-first load shedding + margin-call manual escalation queue), `UserFeatureStore` (`<2ms` Redis vectors + Groww `MKTX-004` 3-archetype simulation), and Zerodha 150K peak order + 20x load profiles.

---

## 1. Prerequisites & Decisions Needed From User

| Item | Purpose | Default if Unspecified |
| :--- | :--- | :--- |
| Daily Notification Budget Allowance | Section C6.3 assigns variable budget costs per priority | Default daily budget = `15` points/user (`CRITICAL = 0`, `HIGH = 1`, `MEDIUM = 2`, `LOW = 3`), converting over-budget `LOW`/`MEDIUM` to digest |
| Suppressed Notifications Storage | Section C6.4 tracks suppressed notifications alongside DLQ | Track suppressed items via queryable `GET /api/v1/analytics/suppressed` backed by `notifications` (`CAPPED`, `QUIET`, `DND`, `LOAD_SHED`, `BUDGET_DIGEST`) + `notification_state_log` |
| Template Governance Flag | Section C3.3 requires human review for borderline templates | Add `review_status: 'APPROVED' | 'PENDING_REVIEW'` validation in `TemplateRegistry` |

---

## 2. Workstreams & Production Implementation Tasks (Part C Phase 2)

### Workstream C2.1 — Two-Phase Qualification & Delivery Separation (`Section C6.2` — Slack Architecture)
1. **`EventQualificationService` (`src/notifications/engine/qualificationService.ts`):**
   - Explicitly decouple **Phase 1: Qualification (Should we notify?)** from **Phase 2: Delivery (How/where to render & send?)** so unqualified events never consume template-rendering or delivery-queue resources:
     - Evaluates: user presence/active status, mute/category preferences, DND promotional eligibility, notification budget / frequency caps, quiet hours, and backpressure load-shedding.
     - Produces a **deterministic qualification decision** (`QUALIFIED | SUPPRESSED_DND | SUPPRESSED_CAP | SUPPRESSED_BUDGET_DIGEST | DEFERRED_QUIET | LOAD_SHED`) with separated `notified_state` vs `delivery_state` metrics (`Section C6.4`).
   - Refactor `NotificationPipelineEngine.processCreatedNotifications()` to run `EventQualificationService` **before** heavy email HTML rendering & RabbitMQ dispatch.

---

### Workstream C2.2 — Slack "Notification Budget" & Graceful Digest Conversion (`Section C6.3`)
1. **`NotificationBudgetService` (`src/compliance/frequency-cap/notificationBudget.ts`):**
   - Implement a Redis-backed daily user **Notification Budget** (default `15` budget units / 24h):
     - `CRITICAL (priority=1)` and `Regulatory` notifications cost **`0` units** (never spend or get blocked by budget).
     - `HIGH (2)` costs `1`, `MEDIUM (3)` costs `2`, `LOW (5)` costs `3` (escalating cost on repeated category bursts).
   - When a user's budget is exhausted, **do not silently drop** valid low-priority events—automatically convert them into **`digest_pending` (`QUIET`/`BUDGET_DIGEST`)** batch delivery scheduled for the user's daily digest window!

---

### Workstream C2.3 — Suppressed-Notification Ledger & TRAI Governance (`Sections C3.3` & `C6.4`)
1. **Suppressed Notifications Analytics (`GET /api/v1/analytics/suppressed`):**
   - Expose breakdown of all suppressed notifications (`CAPPED`, `QUIET`, `DND`, `LOAD_SHED`, `BUDGET_DIGEST`) by `event_type`, `channel`, and `reason`—giving product & compliance teams visibility into over-notification hotspots (`Section C6.4`: *"Use dead-letter tracking not just for failed deliveries, but for suppressed notifications"*).
2. **Template Classification Governance & Automated DND Self-Reporting (`Section C3.3`):**
   - Enforce `classification` (`TRANSACTIONAL | PROMOTIONAL`) + `review_status` (`APPROVED | PENDING_REVIEW`) on `TemplateDefinition` in `TemplateRegistry` (blocking unapproved `PROMOTIONAL` templates from live dispatch).
   - Add automated DND compliance self-check helper in `ComplianceAuditService` (`checkForViolationsAndSelfReport()`) triggering `DNDViolationDetected` (`CRITICAL`) immediately if any anomaly occurs.

---

### Workstream C2.4 — Comparative Analysis & 8 Anti-Pattern Verification Suite (`Section C7`)
1. **Fintech Comparative Analysis Document (`docs/case-studies/fintech-comparative-analysis.md`):**
   - Full comparison matrix (`Section C7.1`) across **Zerodha, Groww, Paytm Money, Angel One, and Zetheta Wealth (`BE-6B`)** covering Event Bus, Cache, Template Engine, Personalisation, Languages, Frequency Capping, DND Compliance, Circuit Breakers, and Priority Queues.
   - Detailed architecture proof against all **8 Anti-Patterns (`Section C7.2`)**:
     1. *The Fire Hose* -> `EventQualificationService` + `NotificationBudgetService` + `FrequencyCapService`
     2. *Synchronous Delivery* -> `202 Accepted` + Kafka + RabbitMQ async workers
     3. *Shared Queue Hell* -> Dedicated `notification-critical` Kafka topic + RabbitMQ `x-max-priority`
     4. *Stale DND Cache* -> Pre-dispatch TRAI DND check inside `DeliveryOrchestrator` milliseconds before SMS send
     5. *Template Monolith* -> Externalized versioned Handlebars templates + 5 JSON locale bundles
     6. *Retry Storm* -> Jittered exponential backoff + retry budget monitor + Circuit Breaker
     7. *Silent Failure* -> Typed `AppError`/`TransientError`, `dead_letter_queue`, Prometheus + `AlertingService`
     8. *Log Blindness* -> UUID v4 `correlation_id` propagated across API, Kafka, RabbitMQ, DB, and masked Pino JSON logs.
2. **Automated Anti-Pattern Audit Test Suite (`tests/unit/antiPatternsAudit.test.ts`):**
   - Programmatically verifies all 8 anti-patterns remain prevented across the codebase (async `202` ingestion, separate `notification-critical` routing, pre-dispatch DND invocation, externalized template loading, jittered retry cap, correlation ID logging, and non-silent DLQ/error escalation).

---

## 3. Part C Phase 2 Exit Criteria

1. `EventQualificationService` cleanly separates qualification from delivery, avoiding template/queue work for suppressed events.
2. `NotificationBudgetService` enforces zero-cost `CRITICAL` alerts and converts over-budget `LOW`/`MEDIUM` notifications to digest rather than dropping them.
3. `GET /api/v1/analytics/suppressed` exposes suppressed-notification hotspots, and `TemplateRegistry` enforces classification/review governance.
4. `docs/case-studies/fintech-comparative-analysis.md` and `tests/unit/antiPatternsAudit.test.ts` pass completely alongside `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build`.
