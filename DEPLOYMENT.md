# Production Deployment Guide & Checklist (`BE-6B`)

This checklist governs deploying **Zetheta Wealth — Event-Driven Notification Engine** into staging or production environments cleanly and securely.

---

## 1. Environment & Secrets Provisioning
1. Copy `.env.example` to `.env` locally (or inject via Kubernetes Secrets / AWS Secrets Manager / Vault in production — **never commit `.env`**).
2. Generate cryptographically strong secrets:
   - `PII_ENCRYPTION_KEY`: 64-char hex key (AES-256-GCM)
   - `PII_HMAC_KEY`: 64-char hex key (HMAC-SHA256 blind indexes)
   - `JWT_ACCESS_SECRET` & `JWT_REFRESH_SECRET`: 32+ random characters
   - `MSG91_WEBHOOK_SECRET`, `TWILIO_WEBHOOK_SECRET`, `WHATSAPP_WEBHOOK_SECRET`
3. Configure compliance & scaling defaults:
   - `DAILY_NOTIFICATION_BUDGET=15` (`CRITICAL=0, HIGH=3, MEDIUM=2, LOW=1`)
   - `WHATSAPP_BUSINESS_TIER=2` (`10,000` users/day, `80 msg/s`; configurable `1–4`)
4. Configure strict production delivery guard:
   - `NODE_ENV=production`
   - `PROVIDER_MODE=sandbox` (or `hybrid`)
   - `ALLOW_MOCK_FALLBACK=false` (ensures unconfigured channels fail closed as `disabled` rather than silently mocking customer messages)

---

## 2. Database Migrations, Partitioning & Retention
1. Provision **PostgreSQL 15+** with TLS (`DB_SSL=true`) and pool sizing (`DB_POOL_MIN`, `DB_POOL_MAX`).
2. Run migrations and initial verification:
   ```bash
   npm run migrate:latest
   ```
3. Schedule monthly cron/job ahead of month-end to create upcoming `notifications_yYYYYmMM` range partitions.
4. Schedule daily 90-day PII retention scrubbing via `PrivacyAndRetentionService.scrubExpiredNotificationContent(90)`.

---

## 3. Infrastructure & Container Build
1. Build the multi-stage production image using `.dockerignore` (`node:20-alpine`, non-root `USER node`, `--omit=dev`):
   ```bash
   docker build -t zetheta-notification-engine:latest .
   ```
2. Start full stack with health checks and resource limits:
   ```bash
   docker-compose up -d
   ```
3. Verify Redis security flags in `docker-compose.yml`: password auth enabled and dangerous commands (`FLUSHALL`, `FLUSHDB`, `KEYS`) renamed/disabled.

---

## 4. Health Probes, Observability & Alerting
1. **Kubernetes / Container Probes:**
   - Liveness: `GET /health/live` -> `200 OK`
   - Readiness: `GET /health/ready` -> `200 OK` (`503` automatically during DB/Redis outage or `draining` graceful shutdown)
   - Deep status: `GET /health` -> PostgreSQL, Redis, Kafka, RabbitMQ, Providers, Circuit Breakers
2. **Prometheus & Alertmanager:**
   - Scrape `GET /metrics`
   - Load alerting rules from [`docs/alerting-rules.yml`](docs/alerting-rules.yml) (`HighDLQDepth`, `DeliveryLatencySpike`, `HighFailureRate`, `KafkaConsumerLag`, `FrequencyCapExhaustion`)
   - Configure `ALERT_WEBHOOK_URL` for `CRITICAL` alerts including `DNDViolationDetected`

---

## 5. Pre-Release Verification & Rollback Plan
1. Pre-deploy verification gates:
   ```bash
   npm run format:check
   npm run lint
   npm run typecheck
   npm run test:coverage
   npm run build
   npm audit --omit=dev --audit-level=critical
   ```
2. **Graceful Shutdown:** Sending `SIGTERM`/`SIGINT` triggers `/health/ready` `503` drain mode, halts retry polling, drains in-flight ticks, closes Socket.IO, Fastify, Kafka, RabbitMQ, Redis, and DB pool before exit.
3. **Rollback:** Keep previous tagged Docker image + DB backward-compatible migrations; if error rate or P99 latency spikes post-deploy, revert container tag and verify `/health` and `/api/v1/dlq`.
