# Sequence Diagram 3: Provider Failover & Circuit Breaker Recovery

```mermaid
sequenceDiagram
  autonumber
  participant W as SMS Delivery Worker
  participant CB as MSG91 Circuit Breaker
  participant M as MSG91 Adapter
  participant T as Twilio Adapter
  participant R as Redis Idempotency Lock
  participant A as Alerting Service

  W->>R: Acquire dispatch:idemp:{notificationId}
  loop 5 transient 503 failures within 60s
    W->>CB: canExecute() -> CLOSED
    W->>M: send() -> 503 Service Unavailable
    M-->>CB: recordFailure()
  end
  CB->>CB: Transition CLOSED -> OPEN (60s cooldown)
  CB->>A: Emit ProviderCircuitOpen (HIGH)
  W->>CB: Next SMS -> OPEN (skipped immediately)
  W->>T: Failover to secondary Twilio adapter -> SENT
  Note over CB: After 60s cooldown -> HALF_OPEN
  W->>M: Single probe request -> 200 OK
  CB->>CB: Transition HALF_OPEN -> CLOSED
  Note over R: Messages already sent via Twilio retain idempotency lock -> zero double-sends
```
