# Database Schema Design (PostgreSQL 15)

This document summarizes the Phase 1 database schema implemented in `src/database/migrations/202612040001_initial_schema.ts`.

## Core Tables

1. **`users`**: Stores user metadata, IANA `timezone`, `preferred_language` (`en|hi|mr|ta|te`), `segment`, quiet hours (`quiet_hours_start`, `quiet_hours_end`), AES-256-GCM encrypted `phone_encrypted` & `email_encrypted`, and deterministic HMAC-SHA256 blind indexes (`phone_hash`, `email_hash`).
2. **`notifications`** (`PARTITION BY RANGE (created_at)`): Monthly declarative partitions (`notifications_yYYYYmMM` + `notifications_default`) with composite `PRIMARY KEY (id, created_at)` and `correlation_id` for distributed tracing.
3. **`notification_state_log`**: Immutable append-only audit log of every lifecycle state transition (`CREATED -> ENRICHED -> ROUTED -> QUEUED -> SENT -> DELIVERED -> READ`, plus `CAPPED`, `QUIET`, `DND`, `FAILED`, `RETRYING`, `DLQ`, `BOUNCED`).
4. **`dead_letter_queue`**: Tracks exhausted/permanent delivery failures with composite FK `(notification_id, notification_created_at)` referencing `notifications(id, created_at)`.
5. **`user_preferences`**: Layered per-category, per-channel preferences using `event_type VARCHAR(10) NOT NULL DEFAULT '*'` inside `PRIMARY KEY (user_id, event_category, event_type, channel)`.
6. **`templates`**: Versioned template registry with A/B weights and `TRANSACTIONAL`/`PROMOTIONAL` classification.
7. **`delivery_providers`**: Provider metadata, cost defaults in paisa, and rate limits.
8. **`dnd_registry`**: Local TRAI DND scrubbing cache keyed by `phone_hash` with `category_1_opted_in`.
9. **`consent_records`**: Immutable opt-in/opt-out ledger (TRAI Category 1, WhatsApp Business opt-in, Email consent).

## Indexing Strategy (Section A8.2)
- `idx_notifications_user_status_channel`: Composite B-tree `(user_id, status, channel)`
- `idx_notifications_worker_queue`: Partial index `(status) WHERE status IN ('QUEUED', 'RETRYING')`
- `idx_notifications_created_brin`: `BRIN (created_at)` for time-range analytics scans
- `idx_notifications_personalisation_gin`: `GIN (personalisation_data)` for JSONB queries
- `idx_notifications_event_created`: Composite `(event_type, created_at)` for analytics aggregations
