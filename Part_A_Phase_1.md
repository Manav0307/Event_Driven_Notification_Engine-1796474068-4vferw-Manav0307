# Part A — Phase 1 Execution Plan: Foundation, Event Pipeline, Persistence, Templating & Compliance Core

**Project:** Event-Driven Notification Engine with Multi-Channel Delivery (`BE-6B`)  
**Source Basis:** `problem_description/01_Problem_Statement_Summary_and_Part_A.txt` (Pages 1–25, Sections A1–A2, A4–A6, A8, A10 baseline, A13), aligned with `04_Repository_Structure_Section_E2.md` (Section E2), Section E1 (Tech Stack), Section E3 (`.zetheta-project.json`), Appendix A (API Contracts), and Appendix C (Docker Compose).  
**Goal of Phase 1:** Stand up a production-grade infrastructure, database layer, strict TypeScript codebase, Kafka event ingestion & deduplication pipeline, 25+ financial event taxonomy with validation, Handlebars localisation/template engine (5 languages), layered user preference service, TRAI DND compliance & consent ledger, multi-dimensional frequency capping, and timezone-aware quiet hours enforcement.

---

## 1. Phase 1 Scope & Architectural Boundary

Phase 1 covers the **entire upstream pipeline** from API/broker event ingestion through enrichment, compliance filtering, personalisation/template rendering, and persistent state logging—leaving notifications cleanly in `QUEUED` / `CAPPED` / `QUIET` / `DND` states ready for Phase 2's multi-channel delivery workers, circuit breakers, retries, DLQ, analytics, and observability hardening.

### Included Part A Sections
- **A1:** Event-Driven Architecture Fundamentals (Event Sourcing state log, CQRS write-side, Kafka primary bus, RabbitMQ queue prep, Redis state/cache)
- **A2:** Financial Event Taxonomy (all 25+ events across `TXNX`, `RISK`, `SIPX`, `MKTX`, `REGX`)
- **A4:** Template Engine & Personalisation (Handlebars, derived fields, locale formatting, 5 languages, versioning, A/B metadata)
- **A5:** User Preference Management (4-layer hierarchy, Redis caching + invalidation, digest flag support)
- **A6:** TRAI DND Compliance, Consent Management, Frequency Capping & Quiet Hours Enforcement
- **A8:** Database Schema Design (PostgreSQL 15 partitioned tables, audit log, DLQ table, indexes)
- **A10 (Baseline):** Env/secrets hygiene (`.env.example`, `.gitignore`), Zod strict input validation, template-injection protection, non-root Dockerfile skeleton
- **A13 (Pre-Execution Audit):** Identification & production-safe resolution of specification errors in Part A

---

## 2. Prerequisites & Decisions Needed From User

Before beginning code execution, confirm the following inputs:

| Item | Purpose | Default if Unspecified |
| :--- | :--- | :--- |
| `intern_id`, `intern_name`, `intern_email`, `github_username` | Required for `.zetheta-project.json` (Section E3) & repo naming (`BE-6B-NotificationEngine-[YourName]`) | Placeholder tokens until provided |
| HTTP Framework | Section E1 specifies Express.js or Fastify | **Fastify** (preferred in E1 for throughput) |
| Query Builder / ORM | Section E1 specifies Prisma or Knex.js | **Knex.js** (gives direct SQL control for PG 15 declarative partitioning, BRIN/GIN/partial indexes) |
| Spec Error Handling | Section A13 notes 5 deliberate spec errors (e.g., PG partitioned PK, `COALESCE` in PK) | Fix DDL/logic so production code runs cleanly, and log original spec defects in `README.md` -> `Document Error Log` |

---

## 3. Workstreams & Production Implementation Tasks

### Workstream 1.1 — Repository Scaffolding, Tooling & Infrastructure (E1, E2, E3, Appendix C)
1. **Exact Repository Layout (Section E2):**
   - Initialize `BE-6B-NotificationEngine-[YourName]` (or workspace root) matching the exact tree in `04_Repository_Structure_Section_E2.md`:
     - `.github/workflows/ci.yml`
     - `docs/` (`architecture.md`, `api-specification.yaml`, `event-taxonomy.yaml`, `database-schema.md`, `sequence-diagrams/`, `performance-benchmarks.md`)
     - `src/` (`config/`, `events/{models,validators,taxonomy.yaml}`, `notifications/{engine,routing,state-machine}`, `delivery/{providers,circuit-breaker,retry}`, `templates/{engine,definitions,locales}`, `preferences/`, `compliance/{dnd,frequency-cap,quiet-hours}`, `analytics/`, `api/{routes,middleware,validators}`, `database/{migrations,seeds,models}`, `utils/`)
     - `tests/{unit,integration,e2e,load}`
     - `templates/` (Handlebars `.hbs` and `.txt` files)
     - Root files: `docker-compose.yml`, `docker-compose.test.yml`, `Dockerfile`, `.env.example`, `.zetheta-project.json`, `tsconfig.json`, `jest.config.ts`, `package.json`, `README.md`, `ARCHITECTURE.md`, `CHANGELOG.md`, `DEPLOYMENT.md`.
2. **TypeScript & Quality Gates:**
   - Node.js 20 LTS + TypeScript 5.x (`strict: true`, `noImplicitAny: true`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`).
   - ESLint (`@typescript-eslint/recommended`) + Prettier + Jest (`jest.config.ts` with ts-jest & Supertest).
   - Commit `package-lock.json` with pinned dependency versions (Section A10.3).
   - `.github/workflows/ci.yml`: lint, typecheck, unit tests, and migration validation on PR/push.
3. **Docker Compose & Container Security (Appendix C + Section A10.3):**
   - `docker-compose.yml` with `postgres:15-alpine`, `redis:7-alpine` (with `--requirepass` + dangerous commands renamed/disabled), `confluentinc/cp-zookeeper:7.5.0`, `confluentinc/cp-kafka:7.5.0` (6 partitions default), `rabbitmq:3.12-management-alpine`, and `app` service.
   - Add healthchecks, named volumes, network isolation, and CPU/memory resource limits on every service.
   - `docker-compose.test.yml` for isolated ephemeral CI/integration test execution.
   - Multi-stage `Dockerfile` running as non-root `USER node`, no baked-in secrets.
   - `.env.example` documenting all required env vars (`DB_*`, `REDIS_*`, `KAFKA_*`, `RABBITMQ_*`, `JWT_*`, `PII_ENCRYPTION_KEY`, provider sandbox keys); ensure `.env` is in `.gitignore`.

---

### Workstream 1.2 — PostgreSQL 15 Partitioned Schema, Migrations & Seeds (Section A8, A5.2, A13)
1. **Core Tables & Spec-Error Corrections:**
   - `users`: `id UUID PRIMARY KEY`, encrypted `phone_number`, encrypted `email`, `phone_hash` / `email_hash` (HMAC-SHA256 for indexed lookups), `full_name`, `preferred_language` (`en|hi|mr|ta|te`), `timezone` (IANA, default `Asia/Kolkata`), `segment` (`retail|active_trader|premium|passive`), `quiet_hours_start` (default `21:00`), `quiet_hours_end` (default `08:00`), timestamps.
   - `notifications` (`PARTITION BY RANGE (created_at)`):
     - **Spec Fix (A13):** Use `PRIMARY KEY (id, created_at)` because PostgreSQL requires the partition key in any PK/UNIQUE constraint on a partitioned table.
     - Pre-create monthly partitions (current month + next 6 months + `notifications_default`) and a partition-management helper/migration.
     - Columns per A8.1: `id`, `event_type`, `event_id`, `correlation_id` (UUID v4 for A11.1 Pillar 3), `user_id`, `channel`, `priority` (1=CRITICAL, 2=HIGH, 3=MEDIUM, 5=LOW), `status`, `template_id`, `template_version`, `personalisation_data JSONB`, `rendered_content JSONB`, `provider`, `external_id`, `delivery_attempts`, `max_retries`, `next_retry_at`, `delivered_at`, `read_at`, `failed_reason`, `cost_paisa`, `metadata JSONB`, `created_at`, `updated_at`.
   - `notification_state_log` (immutable append-only event sourcing log):
     - Columns per A8.1: `id BIGSERIAL PRIMARY KEY`, `notification_id UUID NOT NULL`, `notification_created_at TIMESTAMPTZ`, `from_status`, `to_status`, `actor`, `metadata JSONB`, `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`.
   - `dead_letter_queue`:
     - **Spec Fix (A13):** Reference `(notification_id, notification_created_at)` to `notifications(id, created_at)` (or store `notification_created_at` alongside FK) so foreign key integrity works with declarative partitioning.
   - `user_preferences`:
     - **Spec Fix (A13):** Avoid `COALESCE(event_type, '*')` inside `PRIMARY KEY` (invalid in PostgreSQL). Instead use `event_type VARCHAR(10) NOT NULL DEFAULT '*'` inside `PRIMARY KEY (user_id, event_category, event_type, channel)`, or a surrogate UUID PK with a unique index.
   - `templates` (versioned config + A/B weight + `classification`: `TRANSACTIONAL | PROMOTIONAL`), `delivery_providers`, `dnd_registry` (local daily-refreshed scrubbing cache), `consent_records` (immutable opt-in/opt-out ledger with channel, category, timestamp, IP, consent text).
2. **Required Indexes (Section A8.2):**
   - Composite B-tree index on `notifications (user_id, status, channel)`
   - Partial index on `notifications (status) WHERE status IN ('QUEUED', 'RETRYING')`
   - `BRIN` index on `notifications (created_at)`
   - `GIN` index on `notifications USING GIN (personalisation_data)`
   - Composite index on `notifications (event_type, created_at)`
   - Indexes on `notification_state_log (notification_id)` and `notification_state_log (created_at)`.
3. **Seed Data:**
   - Deterministic seed script generating 1,000+ test users across segments (`premium`, `active_trader`, `passive`, `retail`), 5 locales, ~30% DND-registered, varied consent records, and baseline template definitions.

---

### Workstream 1.3 — Financial Event Taxonomy, Models & Strict Validation (Section A2, Appendix A)
1. **Taxonomy Configuration (`docs/event-taxonomy.yaml` & `src/events/taxonomy.yaml`):**
   - Define all 25 events across the 5 categories with exact metadata (`code`, `name`, `category`, `urgency`, `priority_int`, `regulatory_mandate`, `dnd_classification`, `allowed_channels`, `mandatory_channels`, `max_latency_ms`, `personalisation_fields`):
     - `TXNX-001`..`TXNX-005`: Buy/Sell Order Executed, Order Rejected, Dividend Credited, Funds Deposited.
     - `RISK-001`..`RISK-005`: Margin Call Warning, Margin Shortfall, Position Squared Off, Portfolio Risk Alert, Concentration Alert.
     - `SIPX-001`..`SIPX-005`: SIP Due Reminder, SIP Executed, SIP Failed, SIP Step-Up Reminder, Goal Milestone Reached.
     - `MKTX-001`..`MKTX-005`: Price Alert Triggered, Circuit Breaker Hit, Market Open/Close, 52-Week High/Low, Earnings Announcement.
     - `REGX-001`..`REGX-005`: KYC Expiry Warning, Nominee Update Reminder, Contract Note Generated, Tax Statement Available, Regulatory Policy Change.
2. **Strict TypeScript Interfaces & Zod Schemas (`src/events/models`, `src/events/validators`):**
   - Discriminated union types for all 25 event payloads.
   - Strict Zod schemas rejecting unknown fields (`.strict()`, matching Section A10.1B `no allowUnknown`), enforcing positive numeric values, future deadlines where applicable, and returning exact `422 Unprocessable Entity` payload shape from Appendix A (`error: "VALIDATION_FAILED"`, `details: [{ field, error }]`, `request_id`).
   - Event Factory (`tests/` helper + `src/events/`) to generate valid/edge-case test payloads for all 25 event types.

---

### Workstream 1.4 — Kafka Event Ingestion, Idempotency & Enrichment Pipeline (Section A1, A11, Appendix A & B)
1. **Kafka Topics & Partitioning Strategy:**
   - `notification-critical`: Dedicated topic for `CRITICAL` (`priority=1`, e.g., `RISK-001`, `RISK-002`, `RISK-003`, `MKTX-002`) with dedicated consumer group (`cg-critical-notifications`) so non-critical bursts never cause priority inversion (Lessons C1/C4).
   - `notification-events`: Primary topic partitioned by `user_id` hash (`6+` partitions) for `HIGH`, `MEDIUM`, `LOW` events (`cg-standard-notifications`).
   - `notification-dlq`: Ingestion-level DLQ for poison/unparseable broker payloads.
2. **Idempotent Producer & Resilient Consumer Configuration:**
   - Producer: `idempotent: true` (`enable.idempotence=true`), `acks: -1` (`all`), compression (`snappy`/`gzip`), correlation ID (`UUID v4`) injected into Kafka message headers.
   - Consumer: `autoCommit: false` (manual offset commits after durable DB/state persistence for at-least-once semantics).
   - Explicit tuning & documentation of `session.timeout.ms`, `heartbeat.interval.ms`, `max.poll.interval.ms`, and `partition.assignment.strategy` (`CooperativeStickyAssignor` to minimize stop-the-world rebalances — directly answers Section A12 Question 1).
3. **Ingestion API (`POST /api/v1/events`) & Deduplication:**
   - Fastify route conforming to Appendix A (`202 Accepted` response with `notification_id`, `event_id`, `status: "CREATED"`, `channels_targeted`, `estimated_delivery_ms`, `created_at`).
   - Redis-backed deduplication using idempotency key (`event_type + source_entity_id/user_id + timestamp_window` or caller-provided `idempotency_key`) with atomic `SET key 1 NX EX <ttl>` to block market-feed duplicate storms before fan-out.
4. **Notification Lifecycle State Machine (`src/notifications/state-machine`):**
   - Enforce legal transitions (`CREATED -> ENRICHED -> ROUTED -> QUEUED -> SENT -> DELIVERED -> READ`, plus side branches `CAPPED`, `QUIET`, `DND`, `FAILED`, `RETRYING`, `DLQ`, `BOUNCED`).
   - Every transition atomically updates `notifications.status` and inserts an immutable `notification_state_log` row with `actor` and `metadata`.
5. **Enrichment Service:**
   - Resolves user profile (with Redis cache-aside + DB fallback), preference hierarchy, locale, and timezone; records `ENRICHED` transition.

---

### Workstream 1.5 — Template Engine, Personalisation & Localisation (Section A4)
1. **Handlebars Engine (`src/templates/engine`):**
   - Load versioned templates from DB/filesystem (`templates/` + `src/templates/definitions/`) with hot-reload/cache invalidation.
   - Register custom Handlebars helpers:
     - `formatCurrency` (Indian numbering `₹1,00,000` vs `$100,000` via `Intl.NumberFormat('en-IN')` / locale)
     - `formatDate` (per user IANA timezone & locale)
     - `truncateSms` (smart word-boundary truncation to `<= 160` chars with ellipsis + short tracking link)
     - Conditional helpers (`ifPositive`, `eq`, etc.).
   - Security (A10.1B): Strip/escape dangerous prototype access and disallow raw user strings inside triple-brace `{{{...}}}`; default to auto-escaped `{{field}}`.
2. **Personalisation Pipeline & A/B Versioning:**
   - Resolve user context -> compute derived fields (e.g., P&L, portfolio impact %, shortfall) -> validate required `personalisation_fields` -> apply graceful defaults for missing optional fields -> select active version or weighted A/B variant (`template_version`).
3. **Multi-Language Localisation (`src/templates/locales`):**
   - Support **5 languages**: English (`en`), Hindi (`hi`), Marathi (`mr`), Tamil (`ta`), Telugu (`te`).
   - Deterministic fallback chain: requested locale + channel -> English (`en`) + channel -> fallback text.
   - Author full multi-channel templates (`sms`, `email` HTML + text, `push`, `whatsapp`, `in_app`) for all **25 event types** in `en` plus localized `hi`, `mr`, `ta`, `te` translations.

---

### Workstream 1.6 — User Preference System (Section A5, Appendix A)
1. **4-Layer Preference Hierarchy Resolver (`src/preferences/`):**
   - Layer 1: System Defaults -> Layer 2: Segment Overrides -> Layer 3: User Explicit Preferences -> Layer 4: Regulatory Overrides (non-disableable SEBI/AMFI/Banking/Exchange mandates).
2. **Preference APIs (Appendix A):**
   - `GET /api/v1/users/:userId/preferences`: Returns `global_preferences`, `category_preferences`, `regulatory_overrides` (`cannot_disable: true`), and `updated_at`.
   - `PUT /api/v1/users/:userId/preferences`: Updates category/channel/digest settings, returns `warnings` array when disabling non-mandatory channels for categories containing regulatory alerts, sets `cache_invalidated: true`, and emits preference-change analytics event.
   - `GET /api/v1/notifications/:notificationId`: Returns notification summary, rendered content, `state_history`, `compliance` snapshot, `cost_paisa`, and `latency_ms` (Appendix A).
3. **Redis Caching & First-Access Migration:**
   - Cache resolved preferences in Redis (`pref:{userId}`), invalidate atomically on `PUT`, and lazily materialize Layer 1 defaults on first access for legacy/uninitialized users.
4. **Digest Mode Support:**
   - Support `immediate`, `hourly`, and `daily` digest modes for eligible `LOW`/`MEDIUM` non-regulatory events.

---

### Workstream 1.7 — Compliance Core: TRAI DND, Frequency Capping & Quiet Hours (Section A6)
1. **TRAI DND Registry & Classification (`src/compliance/dnd/`):**
   - Daily-refreshed local DND scrubbing cache (`Redis` + `dnd_registry` PG table) with Category 1 (Banking/Insurance/Financial Products) opt-in awareness.
   - Classification engine tagging every template/event strictly as `TRANSACTIONAL` or `PROMOTIONAL` (blocking `PROMOTIONAL` SMS/IVR to DND numbers while allowing `TRANSACTIONAL` with audit record).
   - Immutable `consent_records` service (separate tracking for SMS Category 1, WhatsApp Business opt-in, Email IT Act 2000 consent).
   - Enforce DND check **at the last possible step before SMS/Call dispatch** (Lesson C3) as well as pre-routing eligibility checks, logging `dnd_checked`, `dnd_check_timestamp`, `dnd_result`.
2. **Multi-Dimensional Frequency Capping (`src/compliance/frequency-cap/`):**
   - Implement atomic **Redis Lua scripts** (preventing check-then-increment race conditions) across all 5 dimensions from A6.2:
     1. Global daily: max `12` / rolling 24h (`CRITICAL` + `Regulatory` mandates bypass per spec fix)
     2. Per-channel daily: `SMS: 5`, `Push: 8`, `Email: 3` / rolling 24h (`Regulatory` mandates bypass)
     3. Per-category hourly: max `3` / rolling 60m (`Margin calls` always sent)
     4. Cooldown between same-type: min `15 minutes` (`Price alerts` configurable)
     5. Weekly digest suggestion threshold: `> 8/day` over rolling 7 days.
   - **Redis Outage Fallback (Section A12 Question 4):** Implement an explicit, configurable degradation policy (local in-memory LRU approximate cap for `LOW`/`MEDIUM` + fail-open with audit alert for `CRITICAL`/`HIGH` regulatory events) so Redis downtime never blocks margin calls or crashes the pipeline.
3. **Quiet Hours Enforcement (`src/compliance/quiet-hours/`):**
   - Resolve user's IANA timezone (e.g., `Asia/Kolkata`) via `Intl` / `luxon`.
   - Enforce user-configurable window (default `21:00–08:00`, minimum `6 hours` enforced).
   - Non-critical notifications arriving during quiet hours transition to `QUIET` and enqueue into a Redis sorted set scheduled for user's local `quiet_hours_end`; if queued count `> 5`, aggregate into a morning digest.
   - `CRITICAL` events bypass quiet hours with an explicit audit entry in `notification_state_log`.

---

## 4. Phase 1 Verification & Exit Criteria

Phase 1 is **complete and production-ready** only when all of the following pass:
1. **Infrastructure Boot:** `docker-compose up -d` starts PostgreSQL 15, Redis 7, Zookeeper, Kafka, RabbitMQ cleanly with healthy status; Knex migrations create all partitioned tables and indexes without error; seed script populates 1,000+ users and 25+ templates.
2. **Unit & Integration Test Suites (Jest + Supertest):**
   - Event validation unit tests: **25+ test cases** covering all 25 event types + strict rejection (`422`) of unknown/invalid fields.
   - Template rendering unit tests: **30+ test cases** covering all 5 locales (`en`, `hi`, `mr`, `ta`, `te`), English fallback, Indian currency formatting, missing optional fields, XSS/injection escaping, and `<= 160` char SMS truncation.
   - Preference API & hierarchy integration tests: verify Layer 1 -> Layer 4 overrides, Redis cache hit/invalidation, and regulatory warnings on `PUT`.
   - Compliance test suite: **25+ test cases** covering DND transactional vs promotional filtering, WhatsApp separate consent, atomic Redis Lua frequency caps (all 5 dimensions), CRITICAL bypasses, quiet hours timezone scheduling + morning digest (`> 5` queued), and Redis-down fallback behavior.
   - End-to-end Phase 1 pipeline test: `POST /api/v1/events` -> Kafka -> Deduplication -> Enrichment -> Compliance -> Template Render -> `QUEUED`/`CAPPED`/`QUIET`/`DND` in PostgreSQL with full `notification_state_log` trail.
3. **Quality Gates:** `npm run lint`, `npm run typecheck`, and `npm test` pass with zero errors in CI.
