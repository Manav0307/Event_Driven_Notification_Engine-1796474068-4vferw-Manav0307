# Changelog

## [2.2.0] - Part B Phase 2 (Resilience, Business Impact, Bonus Features & Scorecard)
- Hardened PostgreSQL pool-exhaustion handling (`acquireConnectionTimeout: 5000`, `503 Retry-After`) and Kafka `TransientError` wrapping; added `docs/resilience-playbook.md`.
- Built `BusinessImpactService` (`GET /api/v1/analytics/business-impact`) and `docs/business-impact-report.md` quantifying opt-out reduction, SMS cost savings, and zero DND violations.
- Implemented all 4 Bonus Challenges: Template A/B statistical significance (`GET /api/v1/analytics/ab-tests`), Notification Preview API (`POST /api/v1/notifications/preview`), Intelligent `SendTimeOptimiser`, and Real-Time WebSocket Metrics Dashboard (`GET /dashboard` + `/metrics-stream`).
- Added failure-injection resilience tests, bonus/impact integration tests, OWASP Top 10 security tests, and `docs/Part_B_Scorecard.md`.

## [2.1.0] - Part B Phase 1 (Simulation Datasets & The 5 Architecture Challenges)
- Rebranded simulation environment to **Zetheta Wealth** and added native `REGX-005` emergency translations for all 5 languages (`en`, `hi`, `mr`, `ta`, `te`).
- Built deterministic streaming dataset generators (`src/simulation/datasetGenerator.ts`) and loader (`src/simulation/datasetLoader.ts`), committing sample CSVs in `data/simulation/samples/` while gitignoring full 100K+ local CSVs in `data/simulation/full/`.
- Implemented all 5 Architecture Challenge solutions: Market Crash isolation drill (`Challenge 1`), Provider Outage `<30s` health monitor + non-critical SMS-to-WhatsApp fallback (`Challenge 2`), 90-day TRAI Compliance Audit JSON/CSV API (`Challenge 3`), Notification Storm dedup metrics & incident report (`Challenge 4`), and 5-language `REGX-005` emergency broadcaster with per-language analytics (`Challenge 5`).
- Added live-Docker integration test suite (`tests/live/dockerIntegration.test.ts`) isolated from standalone mocked tests (`npm test` vs `npm run test:live`).

## [2.0.0] - Part A Phase 2 (Delivery, Resilience, Analytics, Security & Observability)
- Implemented unified `DeliveryProvider` adapters for MSG91, Twilio, Nodemailer/Ethereal, FCM/APNS, WhatsApp Cloud API, Socket.io In-App, IVR, and Webhook with per-provider hybrid resolution (`mock | hybrid | sandbox`).
- Added 3-state `ProviderCircuitBreaker` (`CLOSED | HALF_OPEN | OPEN`), 4-factor `ChannelRoutingEngine`, Saga critical escalation, and signed DLR webhook ingestion.
- Built priority-tiered exponential backoff `RetryAndDlqService` with Redis ZSET scheduling, retry budget protection, failure classification, and RBAC-protected DLQ APIs.
- Built CQRS `AnalyticsService` (`delivery-rates`, `channel-performance`, `opt-out-trends`, `costs`), JWT/RBAC (`1h` access TTL + refresh rotation), sliding-window Redis rate limiter, GDPR erasure, and 90-day retention scrubber.
- Added Prometheus `/metrics` (all 9 required metrics), `AlertingService` + `docs/alerting-rules.yml`, deep `/health` probes, C4/sequence docs, and k6 load test suite.

## [1.0.0] - Part A Phase 1 (Core Pipeline, Schema, Templates & Compliance)
- Scaffolded strict TypeScript + Fastify + Docker Compose + GitHub Actions CI + `.zetheta-project.json`.
- Built partitioned PostgreSQL 15 schema, indexes, and 1,000-user seed script.
- Implemented 25 financial event definitions, strict Zod validators, Kafka ingestion, Redis deduplication, 5-locale Handlebars template engine, 4-layer preferences, TRAI DND compliance, Redis Lua frequency capping, and quiet hours.
