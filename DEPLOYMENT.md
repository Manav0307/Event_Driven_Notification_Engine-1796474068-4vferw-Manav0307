# Production Deployment Checklist

1. **Secrets & Environment:** Set strong 64-hex `PII_ENCRYPTION_KEY`, `PII_HMAC_KEY`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, database SSL (`DB_SSL=true`), and Redis `AUTH` password via secrets manager (never commit `.env`).
2. **Provider Mode:** Set `PROVIDER_MODE=sandbox` (or `hybrid`) with `ALLOW_MOCK_FALLBACK=false` in `NODE_ENV=production` so unconfigured channels fail safe instead of mocking sends.
3. **Database:** Run `npm run migrate:latest` to provision monthly partitions and BRIN/GIN/partial indexes; schedule monthly partition pre-creation and 90-day `PrivacyAndRetentionService.scrubExpiredNotificationContent()`.
4. **Container Hardening:** Multi-stage `Dockerfile` runs as non-root `USER node` with CPU/memory limits in `docker-compose.yml` and Redis dangerous commands (`FLUSHALL`, `FLUSHDB`, `KEYS`) disabled.
5. **Observability:** Scrape `/metrics` in Prometheus, load `docs/alerting-rules.yml`, and monitor `/health/ready` and `/health/live`.
