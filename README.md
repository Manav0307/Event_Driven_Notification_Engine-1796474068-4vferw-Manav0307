# Event-Driven Notification Engine with Multi-Channel Delivery (`BE-6B`)

**Simulation Brand:** Zetheta Wealth  
**Project ID:** `493556B`  
**Intern:** Manav Motiramani (`manavmotiramani0713@gmail.com`)  
**GitHub:** [BE-6B-NotificationEngine-ManavMotiramani](https://github.com/Manav0307/BE-6B-NotificationEngine-ManavMotiramani)

---

## Overview

Enterprise-scale, event-driven financial notification backend built with **Node.js 20 LTS, TypeScript 5, Fastify, PostgreSQL 15 (partitioned), Redis 7, Apache Kafka (Confluent), RabbitMQ 3.12, Handlebars, and Docker**.

### Current Implementation Status
- **Part A — Phase 1 & Phase 2 (Complete):** Infrastructure & Docker Compose, PostgreSQL 15 partitioned schema & seeds, 25 financial event types + strict Zod validation, Kafka ingestion & Redis deduplication, 5-locale Handlebars templates (`en`, `hi`, `mr`, `ta`, `te`), 4-layer preferences, TRAI DND & consent ledger, Redis Lua frequency capping, quiet hours, hybrid `DeliveryProvider` adapters (`mock | hybrid | sandbox`), Circuit Breakers & failover, Retry Worker & DLQ APIs, CQRS Analytics, JWT/RBAC, sliding-window rate limits, GDPR erasure, Prometheus `/metrics`, alerting rules, and deep `/health` probes.
- **Part B — Phase 1 (Complete):** Deterministic simulation dataset generators (`sample` + `full` 100K+ workloads), replay loader, Market Crash isolation drill, Provider Outage `<30s` circuit failover + WhatsApp fallback, 90-day TRAI Compliance Audit API, Notification Storm dedup metrics & incident report, and 5-language `REGX-005` emergency dispatcher.
- **Part B — Phase 2 (Complete):** Operational resilience failure-injection suite (DB pool exhaustion, Redis unavailability, Kafka broker disconnect, SMS 500s), Business Impact KPI analyzer, all 4 Bonus Challenges (A/B z-test significance, Preview API, Send-Time Optimisation, WebSocket Metrics Dashboard at `/dashboard`), OWASP tests, and [Part_B_Scorecard.md](docs/Part_B_Scorecard.md).
- **Part C — Phase 1 (Complete):** Paytm Money WhatsApp Tier 2 (`10,000/day`, `80 msg/s`) & quality guard with SMS/Push fallback, Robinhood `LOW`-first `BackpressureController` + manual call escalation, Groww Redis `UserFeatureStore` + 3-archetype `MKTX-004` simulation, and Zerodha 150K peak order burst + `k6-zerodha-150k.js` load test tracking throughput, P95/P99, queue depth, lag, retries, and DLQ.
- **Part C — Phase 2 (Complete):** Slack two-phase `EventQualificationService` (skipping rendering & queue work for suppressed notifications), daily `NotificationBudgetService` (`15` units/user/day; `CRITICAL=0, HIGH=3, MEDIUM=2, LOW=1` with automatic `MEDIUM`/`LOW` digest conversion), `GET /api/v1/analytics/suppressed` ledger, `TemplateRegistry` approval governance, `ComplianceAuditService.checkForViolationsAndSelfReport()`, [fintech-comparative-analysis.md](docs/case-studies/fintech-comparative-analysis.md), and the 8 Anti-Pattern verification suite.
- **Part D (Complete):** `> 80%` Jest coverage gate, request/response Pino logging hooks & drain-aware shutdown, OpenAPI schemas/examples + [Postman collection](docs/postman_collection.json), `.dockerignore`, CI security/secret scanning, and complete [ARCHITECTURE.md](ARCHITECTURE.md) & [DEPLOYMENT.md](DEPLOYMENT.md).

### Architecture & API Documentation
- **Architecture Diagrams (C4, ER & Sequence):** [ARCHITECTURE.md](ARCHITECTURE.md) and [docs/architecture.md](docs/architecture.md)
- **Interactive Swagger UI:** `http://localhost:3000/api-docs` ([docs/api-specification.yaml](docs/api-specification.yaml))
- **Postman Collection:** [docs/postman_collection.json](docs/postman_collection.json)
- **Production Deployment Guide:** [DEPLOYMENT.md](DEPLOYMENT.md)

---

## Simulation Datasets & Testing Workflow

### Sample vs. Full Datasets
- **Committed Sample Datasets (`data/simulation/samples/`):** Lightweight CSVs (`500` events, `200` users, `200` failures, `200` complaints) tracked in Git for fast automated CI tests.
- **Full Local Datasets (`data/simulation/full/`, gitignored):** Complete simulation workloads (`100,000+` events, `10,000` users, `5,000` failures, `2,000` complaints, `12,847` legacy DND violations) generated locally for integration, E2E, and load testing.

```bash
# Generate full local datasets into data/simulation/full/ (gitignored)
npm run generate:datasets

# Regenerate small sample datasets in data/simulation/samples/ (tracked in git)
npm run generate:samples
```

### Mocked vs. Live-Docker Testing
- **Standalone Mocked Tests (`npm test`):** Runs all unit, integration, and E2E suites without Docker (`tests/live` excluded).
- **Live Docker Desktop Tests (`npm run test:live`):** Runs real PostgreSQL 15 partition migrations, `EXPLAIN ANALYZE`, and Redis Lua/dedup checks against Docker containers (`LIVE_DOCKER_TESTS=true`).

### Hybrid Delivery Provider Modes (`PROVIDER_MODE`)
- `mock` (default): All providers run deterministically in local mock mode with zero external credentials.
- `hybrid`: Each provider checks its own `.env` credentials independently—configured channels send live traffic while unconfigured channels cleanly fall back to mock mode (`ALLOW_MOCK_FALLBACK=true`), or transition to `disabled` in strict production (`NODE_ENV=production` + `ALLOW_MOCK_FALLBACK=false`).
- `sandbox`: Live sandbox/production endpoints for configured providers.

---

## Quick Start

```bash
# 1. Copy environment variables
cp .env.example .env

# 2. Install dependencies & start infrastructure
npm ci
docker-compose up -d postgres redis zookeeper kafka rabbitmq

# 3. Run database migrations & seed 1,000 test users
npm run migrate:latest
npm run seed

# 4. Run development server & explore OpenAPI docs at http://localhost:3000/api-docs
npm run dev
```

## Verification Commands

```bash
npm run format:check
npm run typecheck
npm run lint
npm run test:coverage
npm run build
```

---

## Document Error Log (Section A13)

The training specification in Part A contains deliberate technical defects. Identified defects and their production-safe fixes implemented in this repository:

1. **Invalid Primary Key on Partitioned Table (`notifications`, Section A8.1, pp. 17–18):**  
   - *Spec Defect:* `notifications` declares `id UUID PRIMARY KEY` alongside `PARTITION BY RANGE (created_at)`, and `dead_letter_queue` declares `notification_id UUID NOT NULL REFERENCES notifications(id)`. PostgreSQL rejects primary/unique constraints and FKs on partitioned tables unless the partition key (`created_at`) is included.  
   - *Production Fix:* Defined `PRIMARY KEY (id, created_at)` on `notifications` and added `notification_created_at TIMESTAMPTZ` on `dead_letter_queue` with composite FK `(notification_id, notification_created_at) REFERENCES notifications(id, created_at)`.
2. **Invalid Expression inside `PRIMARY KEY` (`user_preferences`, Section A5.2, p. 13):**  
   - *Spec Defect:* `PRIMARY KEY (user_id, event_category, COALESCE(event_type, '*'), channel)` uses a function expression inside a `PRIMARY KEY` constraint, which PostgreSQL forbids.  
   - *Production Fix:* Made `event_type VARCHAR(10) NOT NULL DEFAULT '*'` and declared `PRIMARY KEY (user_id, event_category, event_type, channel)`.
3. **Frequency Cap Regulatory Bypass Gap (Section A6.2, p. 14 vs Section A2.2/A2.6):**  
   - *Spec Defect:* The Global daily cap (12/day) states only `CRITICAL events bypass`, whereas per-channel caps state `Regulatory mandates bypass`. Active traders receiving >12 `HIGH`-priority SEBI-mandatory alerts (`TXNX-001`, `TXNX-002`, `REGX-003`) would have mandatory disclosures blocked.  
   - *Production Fix:* Both `CRITICAL` events and `is_regulatory_mandate` events bypass global and per-channel caps in `FrequencyCapService`.
4. **Retry Formula Off-by-One & SLA Contradiction (Section A9.1, p. 19 vs A2.3/A8.1):**  
   - *Spec Defect:* `min(baseDelay * 2^attempt + jitter, maxDelay)` with `baseDelay=1000ms` produces `2–3s` for `attempt=1` (not `1–2s` as commented), `notifications.max_retries` defaults to `3` while A9.1 specifies `5`/`10`, and `CRITICAL` allows 10 retries up to `60s` max delay (>5 minutes total), violating `<5s`/`<10s` margin-call SLAs.  
   - *Production Fix:* Aligned `max_retries` dynamically by priority at notification creation and planned `2^(attempt - 1)` with immediate cross-provider/cross-channel failover for `CRITICAL` events in Phase 2.
5. **Priority Integer Scale Gap (Section A8.1, p. 17 vs A9.1, p. 19):**  
   - *Spec Defect:* Priority mapping jumps from `3 (MEDIUM)` to `5 (LOW)`, skipping `4`, while `DEFAULT 5` is set on `notifications.priority`.  
   - *Production Fix:* Documented and standardized priority levels `1=CRITICAL`, `2=HIGH`, `3=MEDIUM`, `5=LOW` across taxonomy and validators.
