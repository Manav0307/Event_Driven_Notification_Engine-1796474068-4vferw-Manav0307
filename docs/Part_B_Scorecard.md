# Part B Simulation Scorecard (700 Core + 100 Bonus Points)

**Project:** Zetheta Wealth — Event-Driven Notification Engine (`BE-6B`, Project ID: `493556B`)

## 1. Architecture Score (300 Points — Section B3.1)

| Criterion | Max Pts | Implementation & Verification |
| :--- | :---: | :--- |
| Clean separation of concerns (ingestion, routing, delivery, analytics) | 60 | `src/events/`, `src/notifications/routing/`, `src/delivery/`, `src/analytics/` |
| Proper use of message brokers (Kafka streaming, RabbitMQ routing/DLX) | 60 | `src/events/kafka/kafkaClient.ts`, `src/notifications/routing/rabbitmqPublisher.ts`, `docs/architecture.md` |
| Database design (partitioning, indexing, JSONB) | 50 | `src/database/migrations/202612040001_initial_schema.ts`, `docs/performance-benchmarks.md` |
| Error handling at every layer with no silent failures | 50 | `src/utils/errors.ts`, `src/api/middleware/errorHandler.ts`, `src/delivery/retry/retryService.ts` |
| Horizontal scalability by adding consumers | 40 | Partitioned Kafka consumer groups + stateless RabbitMQ/retry workers + `tests/load/k6-scenarios.js` |
| Security (OWASP Top 10 protections) | 40 | `authMiddleware.ts`, `rateLimiter.ts`, `webhookAuth.ts`, `crypto.ts`, `tests/unit/owaspSecurity.test.ts` |

## 2. Operational Resilience Score (200 Points — Section B3.2)

| Failure Scenario | Max Pts | Verification |
| :--- | :---: | :--- |
| DB connection pool exhaustion graceful degradation | 50 | `src/database/client.ts` (`acquireConnectionTimeout`), `503 Retry-After`, `tests/integration/resilience/failureInjection.test.ts` |
| Redis unavailability fail-open/degraded policy & docs | 50 | `FrequencyCapService` bounded fallback + `docs/resilience-playbook.md` + `failureInjection.test.ts` |
| Kafka broker failure message survival & offset safety | 50 | `autoCommit: false` + idempotent producer `TransientError` + `failureInjection.test.ts` |
| SMS provider 500s circuit breaker activation | 50 | `ProviderCircuitBreaker` + `DeliveryOrchestrator` failover + `failureInjection.test.ts` |

## 3. Business Impact Score (200 Points — Section B3.3)

| Criterion | Max Pts | Verification |
| :--- | :---: | :--- |
| Opt-out rate reduction (`23.4%` -> `< 8%`) | 80 | `BusinessImpactService` + `user_complaints.csv` remediation + `docs/business-impact-report.md` |
| Cost reduction (`₹18.3L` -> `< ₹6L/mo`) | 60 | `ChannelRoutingEngine` cost scoring + `BusinessImpactService` |
| Zero DND violations & audit trail completeness | 60 | `DndComplianceService` + `ComplianceAuditService` + `partBBonusAndImpact.test.ts` |

## 4. Bonus Challenges (+100 Points — Section B3.4)

| Bonus Challenge | Max Pts | Verification |
| :--- | :---: | :--- |
| Template A/B testing with statistical significance (z-test / p-value) | 25 | `src/analytics/abTestingService.ts`, `GET /api/v1/analytics/ab-tests` |
| Notification Preview API | 25 | `POST /api/v1/notifications/preview` (`src/api/routes/notificationsRoutes.ts`) |
| Intelligent Send-Time Optimisation (STO) | 25 | `src/notifications/routing/sendTimeOptimiser.ts` |
| Real-Time WebSocket Metrics Dashboard | 25 | `GET /dashboard` + `/metrics-stream` (`src/observability/metricsStream.ts`) |
