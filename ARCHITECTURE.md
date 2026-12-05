# Architecture Overview — Zetheta Wealth Notification Engine (`BE-6B`)

For extended deep dives see [docs/architecture.md](docs/architecture.md), [docs/database-schema.md](docs/database-schema.md), [docs/sequence-diagrams/](docs/sequence-diagrams/), and [docs/performance-benchmarks.md](docs/performance-benchmarks.md).

---

## 1. C4 Context & Container Architecture

```mermaid
flowchart LR
  Trading["Trading / Margin Engine"] -->|POST /api/v1/events| Engine["Fastify API Gateway (JWT + RBAC + Zod + Rate Limit)"]
  Market["Market Data & SIP Schedulers"] -->|POST /api/v1/events| Engine
  Investors["Zetheta Wealth Investors"] -->|GET/PUT Preferences & WS| Engine
  Engine -->|Topic Routing| Kafka["Apache Kafka (notification-critical | notification-events | notification-dlq)"]
  Engine --> Redis["Redis 7 (Dedup, Pref Cache, Lua Freq Caps, Budget, Feature Vectors, ZSET Queues)"]
  Engine --> PG["PostgreSQL 15 (Monthly Partitioned notifications, state_log, dlq, dnd, consents)"]
  Kafka --> Workers["Phase 1 Qualification (EventQualificationService) -> Phase 2 Render (5 Locales)"]
  Workers --> RMQ["RabbitMQ 3.12 (x-max-priority: 10 + DLX)"]
  RMQ --> Orchestrator["DeliveryOrchestrator (Scoring, Saga, Circuit Breakers, Pre-Send DND, Retry/DLQ)"]
  Orchestrator --> Providers["Hybrid DeliveryProvider Adapters (MSG91/Twilio, SMTP, FCM/APNS, WhatsApp Tier 2, Socket.io)"]
  Engine --> Obs["Prometheus /metrics + Pino JSON Logs + Socket.io /dashboard"]
```

---

## 2. Database Entity-Relationship Diagram (PostgreSQL 15)

```mermaid
erDiagram
  users ||--o{ notifications : triggers
  users ||--o{ user_preferences : configures
  users ||--o{ consent_records : grants
  notifications ||--o{ notification_state_log : audits
  notifications ||--o{ dead_letter_queue : escalates_on_exhaustion

  users {
    uuid id PK
    string external_user_id UK
    text phone_encrypted
    string phone_hash
    text email_encrypted
    string email_hash
    string preferred_language
    string timezone
    string segment
    string quiet_hours_start
    string quiet_hours_end
  }

  notifications {
    uuid id PK
    timestamptz created_at PK
    string event_type
    string event_id
    uuid correlation_id
    uuid user_id FK
    string channel
    int priority
    string status
    string provider
    jsonb personalisation_data
    jsonb metadata
  }

  notification_state_log {
    bigint id PK
    uuid notification_id FK
    timestamptz notification_created_at FK
    string from_status
    string to_status
    string actor
    jsonb metadata
  }

  dead_letter_queue {
    uuid id PK
    uuid notification_id FK
    timestamptz notification_created_at FK
    string failure_classification
    int retry_count
    boolean resolved
  }

  user_preferences {
    uuid user_id PK
    string event_category PK
    string event_type PK
    string channel PK
    boolean enabled
    string digest_mode
  }

  consent_records {
    uuid id PK
    uuid user_id FK
    string channel
    boolean granted
    string consent_type
  }

  dnd_registry {
    string phone_hash PK
    boolean is_dnd_registered
    boolean category_1_opted_in
  }

  templates {
    string template_id PK
    string event_type
    int version
    string classification
  }
```

---

## 3. Key Sequence Flows

### Critical Margin Call (`RISK-001`, End-to-End SLA `< 10s`)

```mermaid
sequenceDiagram
  autonumber
  participant ME as Margin Engine
  participant API as Fastify API
  participant K as Kafka (notification-critical)
  participant Q as Qualification & Template Worker
  participant RMQ as RabbitMQ (priority=10)
  participant DO as DeliveryOrchestrator
  participant DLR as Signed DLR Webhook

  ME->>API: POST /api/v1/events (RISK-001, priority=1)
  API->>K: Publish to notification-critical (idempotent)
  API-->>ME: 202 Accepted (correlation_id)
  K->>Q: Critical consumer picks up event
  Q->>Q: Phase 1 Qualification (DND Exempt, Budget cost=0, FreqCap & Quiet Bypass)
  Q->>RMQ: Phase 2 Render (5 locales) -> notifications.sms & notifications.push (priority=10)
  DO->>DO: Pre-dispatch TRAI DND check -> Circuit Breaker -> MSG91 (failover Twilio) + FCM + In-App
  DO->>DLR: Signed HMAC receipt -> SENT -> DELIVERED -> Analytics & Latency Histogram
```

### Non-Critical Two-Phase Qualification & Suppression

```mermaid
flowchart LR
  Created["CREATED Event"] --> Phase1{"Phase 1: EventQualificationService"}
  Phase1 -->|Load Shed / Budget Digest / Quiet| Quiet["QUIET (Render & Queue Skipped)"]
  Phase1 -->|DND Registered Promo| Dnd["DND (Render & Queue Skipped)"]
  Phase1 -->|Sliding Freq Cap| Capped["CAPPED (Render & Queue Skipped)"]
  Phase1 -->|Qualified| Phase2["Phase 2: Render Handlebars -> ENRICHED -> ROUTED -> QUEUED"]
```

---

## 4. Architecture Decision Records & Scalability Notes

| Decision | Choice | Justification |
| :--- | :--- | :--- |
| Dual Broker Pipeline | Kafka (`notification-critical`, `notification-events`) + RabbitMQ (`x-max-priority`) | Kafka provides durable replay and `user_id` ordering; RabbitMQ enforces priority preemption & DLX per channel. |
| Partitioning Strategy | PostgreSQL 15 `RANGE (created_at)` monthly partitions + `BRIN(created_at)` | Instant partition pruning for 90-day retention scrubbing and `< 25ms` CQRS analytics scans. |
| Slack Two-Phase Model | `EventQualificationService` + `NotificationBudgetService` (`15/day`, `CRITICAL=0, HIGH=3, MEDIUM=2, LOW=1`) | Prevents over-notification fatigue and avoids wasting CPU/queue I/O on suppressed notifications. |
| Hybrid Providers | `PROVIDER_MODE=mock \| hybrid \| sandbox` | Enables zero-credential CI tests while running live channels seamlessly alongside mocked fallbacks. |

1. **Kafka Partition Rebalance:** Uses manual offset commits (`autoCommit: false`) after durable state persistence and Redis idempotency locks (`dispatch:idemp:*`).
2. **Scaling 2M -> 20M/day:** Increase Kafka partitions (`6 -> 32+`), horizontally scale stateless workers per consumer group, shard Redis Lua counters across Redis Cluster, and route analytics queries to PostgreSQL read replicas.
3. **Redis Outage Degradation:** `FrequencyCapService` and `NotificationBudgetService` fail safely to bounded in-memory stores while preserving `CRITICAL` and `Regulatory` delivery.
