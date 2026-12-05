# Challenge 1: The Market Crash Scenario (Section B2.1)

## Scenario
Nifty drops 8% in 30 minutes, triggering **450,000 price alerts (`MKTX-001`)**, **28,000 margin calls (`RISK-001`)**, and **3,200 position squared-off notices (`RISK-003`)**.

## Architecture Guarantees
1. **Topic Isolation:** `priority === 1` (`RISK-001`, `RISK-003`) publish exclusively to Kafka topic `notification-critical` with dedicated consumer group `cg-critical-notifications`, while `MKTX-001` publishes to `notification-events` (`cg-standard-notifications`).
2. **RabbitMQ Priority Separation:** Critical events enqueue at RabbitMQ priority `10` vs `7`/`4`/`1` for standard/low events.
3. **Zero Priority Inversion & Compliance Safety:** Price alerts never delay margin calls (`<10s` P99), while `RISK-*` bypasses frequency caps and quiet hours (audited) and `MKTX-*` respects both.
4. **Verification:** `runMarketCrashPartitionSimulation()` in [marketCrashDrill.ts](../../src/simulation/challenges/marketCrashDrill.ts) + `tests/unit/partBDatasetsAndChallenges.test.ts`.
