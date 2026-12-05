# Sequence Diagram 2: Non-Critical Flow with Frequency Capping (`MKTX-003`)

```mermaid
sequenceDiagram
  autonumber
  participant MDF as Market Data Feed
  participant K as Kafka (notification-events)
  participant ENR as Standard Consumer Group
  participant FC as Redis Lua Frequency Cap
  participant QH as Quiet Hours Service
  participant DB as PostgreSQL State Log

  MDF->>K: Publish MKTX-003 (Market Open, priority=5)
  K->>ENR: Standard Consumer picks up
  ENR->>FC: Atomic Lua check (Global=8/12 PASS, MKTX Hourly=3/3 BLOCK)
  FC-->>ENR: CAPPED (category_hourly, retry_after=900s)
  ENR->>DB: Transition ENRICHED -> CAPPED with reason & timestamp
  ENR->>QH: Check user timezone quiet window (21:00 - 08:00)
  Note over FC,QH: Race Condition Protection: CRITICAL RISK-001 uses separate topic notification-critical and bypasses Lua caps atomically without blocking on standard queues.
```
