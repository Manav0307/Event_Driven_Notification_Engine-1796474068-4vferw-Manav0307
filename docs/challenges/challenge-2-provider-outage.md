# Challenge 2: The Provider Outage (Section B2.2)

## Scenario
Primary SMS provider (`msg91`) goes down at 10:15 AM during active trading with 35,000 SMS queued.

## Architecture Guarantees
1. **Fast Detection (`< 30s`):** `ProviderCircuitBreaker` opens after 5 transient failures within 60s, paired with active `ProviderHealthMonitor` checks.
2. **Primary -> Secondary Failover (`MSG91 -> Twilio`):** `DeliveryOrchestrator` skips `OPEN` circuits and routes immediately to `twilio`, guarded by Redis `dispatch:idemp:{notificationId}` locks to prevent double-sends.
3. **Non-Critical SMS -> WhatsApp Fallback:** When all SMS providers fail/OPEN for `priority > 1` notifications, `DeliveryOrchestrator` reroutes to `whatsapp_cloud`.
4. **Operations Alerting & Safe Recovery:** `ProviderCircuitOpen` alert fires immediately; after 60s cooldown, a single `HALF_OPEN` probe restores `CLOSED` without re-sending already-delivered notifications.
