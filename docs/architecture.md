# System Architecture — Event-Driven Notification Engine (`BE-6B`)

## 1. C4 Context Diagram

```mermaid
flowchart LR
  Trading["Trading / Margin Engine"] -->|POST /api/v1/events| Engine["Notification Engine (BE-6B)"]
  Market["Market Data & SIP Schedulers"] -->|POST /api/v1/events| Engine
  Users["WealthBridge Investors"] -->|GET/PUT Preferences| Engine
  Engine -->|SMS| MSG91["MSG91 / Twilio"]
  Engine -->|Email| SMTP["Nodemailer SMTP / Ethereal"]
  Engine -->|Push| FCM["FCM / APNS"]
  Engine -->|WhatsApp| WA["WhatsApp Cloud API"]
  Engine -->|In-App| WS["Socket.io Clients"]
  Ops["Compliance & SRE Ops"] -->|Analytics / DLQ / Metrics| Engine
```

## 2. Container Architecture

```mermaid
flowchart TD
  API["Fastify API Gateway (JWT + RBAC + Zod + Sliding-Window Rate Limit)"] --> Kafka["Apache Kafka (notification-critical | notification-events)"]
  API --> Redis["Redis 7 (Dedup, Pref Cache, Lua Freq Caps, Quiet ZSET, Retry ZSET)"]
  API --> PG["PostgreSQL 15 (Partitioned notifications, state_log, dlq, dnd, consents)"]
  Kafka --> Workers["Enrichment, Template (5 Locales) & Compliance Workers"]
  Workers --> RMQ["RabbitMQ 3.12 (Priority Queues x-max-priority + DLX)"]
  RMQ --> Delivery["Delivery Orchestrator (Scoring + Saga + Circuit Breakers + Failover)"]
  Delivery --> Providers["Hybrid DeliveryProvider Adapters (live | mock | disabled)"]
  Delivery --> PG
  API --> Prom["Prometheus /metrics & Alerting"]
```

## 3. Hybrid Provider Strategy (`PROVIDER_MODE=mock | hybrid | sandbox`)
- **Per-Provider Resolution:** Each adapter inspects its own `.env` credentials independently.
- **Partial Credential Support:** If `PROVIDER_MODE=hybrid` (or `sandbox` with `ALLOW_MOCK_FALLBACK=true`), configured channels send live traffic while unconfigured channels cleanly run in deterministic mock mode.
- **Strict Production Guard:** When `NODE_ENV=production` and `ALLOW_MOCK_FALLBACK=false`, unconfigured providers transition to `disabled` and are excluded by `ProviderRegistry` so live customer traffic is never silently mocked.
