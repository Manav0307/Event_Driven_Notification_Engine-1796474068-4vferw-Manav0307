# Operational Resilience Playbook (Section B3.2)

## 1. PostgreSQL Connection Pool Exhaustion
- **Configuration:** Knex `acquireConnectionTimeout: 5000ms` (`pool: min=2, max=20`).
- **Behavior:** When pool acquisition times out or PostgreSQL reports `too many clients`, `globalErrorHandler` detects `isPoolExhaustedError()` and returns HTTP `503 Service Unavailable` with `Retry-After: 5` instead of crashing or hanging indefinitely.
- **Consumer Behavior:** Kafka consumers do **not** commit offsets when DB writes fail (`autoCommit: false`), allowing safe at-least-once replay once pool capacity recovers.

## 2. Redis Unavailability (Fail-Open vs. Fail-Closed Trade-offs)
- **Frequency Capping (`FrequencyCapService`):** Uses a **hybrid fail-open / bounded local-LRU strategy**:
  - `CRITICAL` (`priority=1`) and `Regulatory` events **fail open** with `DEGRADED_CRITICAL_BYPASS` audit metadata so margin calls and SEBI mandates are never blocked.
  - Non-critical `LOW`/`MEDIUM` traffic falls back to an in-memory bounded sliding bucket (`max 10,000` user keys) to prevent runaway spam without crashing.
- **Deduplication (`EventDeduplicator`):** Fails open with a warning log to avoid dropping legitimate alerts while downstream DB state-machine/dispatch constraints protect consistency.
- **Preference Cache (`PreferenceService`):** Seamlessly falls back to PostgreSQL `user_preferences`.
- **Rate Limiter (`SlidingWindowRateLimiter`):** Falls back to an in-memory sliding-window map.

## 3. Kafka Broker Failure / Rebalance
- **Producer:** `idempotent: true` (`acks: -1`, `retries: 5`); broker failures throw `TransientError` (`503`), never silently dropping events.
- **Consumer:** Manual offset commit (`autoCommit: false`) executes **only after** `processCreatedNotifications()` completes, guaranteeing zero in-flight message loss across rebalances or broker restarts.

## 4. SMS Provider `500` Outages
- **Circuit Breaker:** `ProviderCircuitBreaker` opens after `5` transient failures in `60s`, transitions `OPEN -> HALF_OPEN` after `60s`, and probes recovery.
- **Failover:** `MSG91 -> Twilio` for SMS (with Redis `dispatch:idemp:*` locks preventing double-sends), and non-critical SMS automatically falls back to `whatsapp_cloud`.
