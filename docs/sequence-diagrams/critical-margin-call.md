# Sequence Diagram 1: Critical Notification Flow (Margin Call `RISK-001`)

End-to-end latency SLA: **< 10 seconds** (`RISK-001` / `RISK-002`).

```mermaid
sequenceDiagram
  autonumber
  participant ME as Margin Engine
  participant API as Ingestion API
  participant K as Kafka (notification-critical)
  participant ENR as Enrichment & Template Worker
  participant DND as TRAI DND & Cap Guard
  participant RMQ as RabbitMQ (priority=10)
  participant SMS as SMS Worker (MSG91 -> Twilio)
  participant PUSH as Push Worker (FCM + In-App)
  participant DLR as DLR Webhook Handler

  ME->>API: POST /api/v1/events (RISK-001, priority=1)
  API->>K: Publish to notification-critical (idempotent producer)
  API-->>ME: 202 Accepted (CREATED)
  K->>ENR: Critical Consumer Group picks up (<100ms)
  ENR->>ENR: Resolve encrypted user context & 5-locale template (hi/en)
  ENR->>DND: Check DND (TRANSACTIONAL exempt) & Freq Cap (CRITICAL bypass, audited)
  DND-->>ENR: Allowed + Quiet Hours bypassed (CRITICAL)
  ENR->>RMQ: Publish to notifications.sms & notifications.push (logical priority=1 -> AMQP x-max-priority=10)
  par Simultaneous Critical Delivery
    RMQ->>SMS: Dispatch SMS (final pre-dispatch DND check)
    SMS-->>SMS: If MSG91 fails -> Circuit Breaker -> Twilio failover
  and
    RMQ->>PUSH: Dispatch Push via FCM + emit Socket.io In-App
  end
  SMS->>DLR: Provider DLR callback (signed HMAC)
  DLR->>DLR: State SENT -> DELIVERED + update analytics & latency histogram
```
