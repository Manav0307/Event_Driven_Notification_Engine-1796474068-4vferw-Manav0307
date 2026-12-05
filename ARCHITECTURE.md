# Architecture Overview

See [docs/architecture.md](docs/architecture.md) for C4 diagrams, hybrid provider resolution, and component interactions, [docs/database-schema.md](docs/database-schema.md) for PostgreSQL 15 partitioning and indexing, and [docs/sequence-diagrams/](docs/sequence-diagrams/) for critical margin call, frequency capping, and failover sequences.

## System Design Interview Readiness (Section A12)

1. **Kafka Partition Rebalance:** Uses `CooperativeStickyAssignor` semantics, manual offset commits (`autoCommit: false`) after durable state persistence, tuned `session.timeout.ms=10000`, `heartbeat.interval.ms=3000`, `max.poll.interval.ms=300000`, and Redis idempotency locks (`dispatch:idemp:*`) to prevent duplicate sends during rebalance.
2. **Margin Call (`RISK-001`) Trace:** Published to dedicated `notification-critical` topic -> `cg-critical-notifications` (<100ms) -> Redis cached user enrichment -> TRAI DND `TRANSACTIONAL` exemption + `CRITICAL` frequency cap & quiet hours bypass -> 5-locale template render -> RabbitMQ `priority=10` -> simultaneous SMS (`MSG91 -> Twilio` failover) + Push (`FCM -> APNS`) + Socket.io In-App -> signed DLR webhook -> `<10s` end-to-end SLA.
3. **Scaling 2M -> 20M/day:** Increase `notification-critical` and `notification-events` partitions (e.g. 6 -> 32+), horizontally scale stateless worker replicas per consumer group, move Redis to Redis Cluster for sharded Lua caps, and offload historical analytics queries to PostgreSQL read replicas + hourly materialised rollups.
4. **Redis Outage Degradation:** `FrequencyCapService` degrades to a bounded in-memory sliding bucket for `LOW`/`MEDIUM` traffic while failing open with audit logs for `CRITICAL` and `Regulatory` events.
5. **Daily Delivery Rate Query:** Monthly `RANGE(created_at)` partitioning prunes historical partitions while `BRIN(created_at)` and `(event_type, created_at)` indexes minimize scanned pages (see [docs/performance-benchmarks.md](docs/performance-benchmarks.md)).
