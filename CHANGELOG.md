# Changelog

## [2.5.0] - Part D (Coverage Gate, API/Postman Docs, Observability & Repo Transfer Readiness)
- Added structured Pino request/response logging hooks (`onRequest`/`onResponse`) in `src/api/app.ts` and drain-aware graceful shutdown (`/health/ready` returns `503` `draining`) in `src/index.ts`.
- Added `PreferenceService.getPreferenceChangeAnalytics()` (`GET /api/v1/analytics/preferences`) and event-sourced `AnalyticsService.getEventSourcedStateMetrics()` (`GET /api/v1/analytics/state-log`); replaced stray `console.log` in `datasetGenerator.ts`.
- Expanded test suite (`tests/unit/partDCoverageAndEdgeCases.test.ts` including mid-delivery preference-change edge case) and enforced Jest `coverageThreshold` (`>= 80%` statements, lines, functions).
- Updated `docs/api-specification.yaml` with Zetheta Wealth branding, request/response schemas & examples, and created `docs/postman_collection.json`.
- Added `.dockerignore`, hardened `.github/workflows/ci.yml` (`format:check`, `npm audit`, secret scan), and expanded `ARCHITECTURE.md`, `DEPLOYMENT.md`, and `README.md`.

## [2.4.0] - Part C Phase 2 (Two-Phase Qualification, Notification Budget, Suppressed Ledger & Anti-Pattern Audit)
- Decoupled Phase 1 Qualification (`EventQualificationService`) from Phase 2 Delivery inside `NotificationPipelineEngine.processCreatedNotifications()`, skipping heavy template rendering and RabbitMQ allocation for suppressed notifications (`CREATED -> DND | CAPPED | QUIET`).
- Implemented Slack-style `NotificationBudgetService` (`DAILY_NOTIFICATION_BUDGET=15` units/user/day; `CRITICAL=0` / regulatory `0`, `HIGH=3`, `MEDIUM=2`, `LOW=1`) converting over-budget `MEDIUM` and `LOW` notifications into queued digests instead of dropping them.
- Added `AnalyticsService.getSuppressedNotificationsReport()` + `GET /api/v1/analytics/suppressed` separating `notified_count`, `delivered_count`, `suppressed_count`, `digest_converted_count`, and over-notification `hotspots`.
- Added `classification` & `review_status` (`APPROVED | PENDING_REVIEW`) governance checks in `TemplateRegistry`/`TemplateEngine`, plus `ComplianceAuditService.checkForViolationsAndSelfReport()` triggering `CRITICAL` `DNDViolationDetected` alerts.
- Added `docs/case-studies/fintech-comparative-analysis.md`, `tests/unit/antiPatternsAudit.test.ts` (all 8 Section C7.2 anti-patterns), `tests/unit/partCPhase2.test.ts`, and `tests/integration/partCPhase2.test.ts`.

## [2.3.0] - Part C Phase 1 (Fintech Case-Study Hardening)
- Added `WhatsAppTierManager` (default Tier 2 = 10,000 unique users/day, 80 msg/s, Tiers 1–4 configurable in `.env`) with template quality monitoring and automatic SMS/Push fallback.
- Built `BackpressureController` (`LOW`-first load shedding, 100% `CRITICAL`/`HIGH` retention) and manual human-call escalation queue for exhausted margin calls.
- Added Redis `UserFeatureStore` (`<2ms` lookup + incremental engagement feedback) and Groww `MKTX-004` 3-archetype routing simulation (`active_trader -> push`, `passive_sip_investor -> email digest`, `dormant_user -> whatsapp`).
- Added Zerodha 150K peak order simulation + `tests/load/k6-zerodha-150k.js` tracking throughput, P95/P99 latency, queue depth, consumer lag, retry rate, and DLQ counts.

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

---

## AI-Accelerated Development Notes (Section E4)
In accordance with Section E4 guidelines, AI assistance was used selectively to accelerate boilerplate and scaffolding while maintaining strict human architecture review and testing verification:
- **Boilerplate & Config Acceleration:** Initial Zod payload validator schemas (all 25 financial event types), 5-locale translation scaffolding (`en`, `hi`, `mr`, `ta`, `te`), Docker Compose / GitHub Actions CI templates, OpenAPI/Postman specs, and consolidated HTML reporting structure.
- **Human Review & Architecture Fixes Applied:** Caught and resolved all 5 specification defects in Section A13 (`PRIMARY KEY (id, created_at)` on monthly partitioned tables, composite DLQ FK, non-expression `user_preferences` PK, SEBI regulatory frequency-cap bypasses, and `2^(attempt - 1)` retry exponential timing), verified Appendix A API schema parity (`digest_mode` enums and preference warnings), implemented `DigestAggregatorService` (`3+` capped push batching), audited OWASP prototype/XSS sanitization, and verified every module via `19` Jest suites (`150+` tests, `> 85%` coverage).
