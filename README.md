# Event-Driven Notification Engine with Multi-Channel Delivery (`BE-6B`)

**Project ID:** `493556B`  
**Intern:** Manav Motiramani (`manavmotiramani0713@gmail.com`)  
**GitHub:** [BE-6B-NotificationEngine-ManavMotiramani](https://github.com/Manav0307/BE-6B-NotificationEngine-ManavMotiramani)

---

## Overview

Enterprise-scale, event-driven financial notification backend built with **Node.js 20 LTS, TypeScript 5, Fastify, PostgreSQL 15 (partitioned), Redis 7, Apache Kafka (Confluent), RabbitMQ 3.12, Handlebars, and Docker**.

### Current Implementation Status
- **Phase 1 (Complete):** Infrastructure & Docker Compose, PostgreSQL 15 partitioned schema & seeds, 25+ financial event taxonomy & strict Zod validation, Kafka ingestion & Redis deduplication, Handlebars personalisation & 5-language localisation (`en`, `hi`, `mr`, `ta`, `te`), 4-layer user preference hierarchy with Redis caching, TRAI DND compliance & consent ledger, Redis Lua atomic frequency capping (with degraded fallback), timezone-aware quiet hours, and core REST APIs (`/api/v1/events`, `/api/v1/users/:userId/preferences`, `/api/v1/notifications/:notificationId`, `/api-docs`).
- **Phase 2 (Planned in `Part_A_Phase_2.md`):** Multi-channel delivery providers (`DeliveryProvider`), Circuit Breakers & failover, Saga escalation, Exponential Backoff Retry Worker & DLQ APIs, CQRS Analytics pipeline, JWT/RBAC & PII hardening, Prometheus `/metrics` & alerting, k6 load testing.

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
npm run typecheck
npm run lint
npm test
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
