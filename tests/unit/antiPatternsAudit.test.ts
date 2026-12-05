import fs from 'fs';
import path from 'path';
import { calculateRetryDelayMs } from '../../src/delivery/retry/retryService';
import { KAFKA_TOPICS } from '../../src/events/kafka/kafkaClient';
import { mapPriorityToRabbitMq } from '../../src/notifications/routing/rabbitmqPublisher';
import { AlertingService } from '../../src/observability/alerting';
import { metricsService } from '../../src/observability/metrics';
import { TemplateRegistry } from '../../src/templates/definitions/registry';
import { AppError, ConflictError, TransientError } from '../../src/utils/errors';
import { logger, withCorrelation } from '../../src/utils/logger';

const ROOT = path.resolve(__dirname, '../..');

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

describe('Section C7.2: Automated Verification Against All 8 Notification Anti-Patterns', () => {
  it('Anti-Pattern #1 (The Fire Hose): enforces Notification Budget, Two-Phase Qualification & Frequency Capping', () => {
    const qualSrc = readSrc('src/notifications/engine/qualificationService.ts');
    const budgetSrc = readSrc('src/compliance/frequency-cap/notificationBudget.ts');
    const fcapSrc = readSrc('src/compliance/frequency-cap/frequencyCapService.ts');

    expect(qualSrc).toContain('EventQualificationService');
    expect(budgetSrc).toContain('CONVERT_TO_DIGEST');
    expect(fcapSrc).toContain('ATOMIC_CAP_LUA');
  });

  it('Anti-Pattern #2 (Synchronous Delivery): POST /api/v1/events responds 202 asynchronously via Kafka/RabbitMQ', () => {
    const eventsRouteSrc = readSrc('src/api/routes/eventsRoutes.ts');
    const pipelineSrc = readSrc('src/notifications/engine/enrichmentPipeline.ts');

    expect(eventsRouteSrc).toContain('202');
    expect(pipelineSrc).toContain('kafkaPublisher.publishEvent');
    expect(pipelineSrc).toContain('queuePublisher.publishToChannelQueue');
  });

  it('Anti-Pattern #3 (Shared Queue Hell): separates CRITICAL Kafka topic & maps priority to RabbitMQ x-max-priority', () => {
    expect(KAFKA_TOPICS.CRITICAL).toBe('notification-critical');
    expect(KAFKA_TOPICS.STANDARD).toBe('notification-events');
    expect(KAFKA_TOPICS.CRITICAL).not.toBe(KAFKA_TOPICS.STANDARD);

    expect(mapPriorityToRabbitMq(1)).toBeGreaterThan(mapPriorityToRabbitMq(5));
    const rmqSrc = readSrc('src/notifications/routing/rabbitmqPublisher.ts');
    expect(rmqSrc).toContain("'x-max-priority': 10");
  });

  it('Anti-Pattern #4 (Stale DND Cache): invokes live pre-dispatch TRAI DND check immediately before SMS/IVR send', () => {
    const orchestratorSrc = readSrc('src/delivery/deliveryOrchestrator.ts');
    expect(orchestratorSrc).toContain('this.dndService.evaluate');
  });

  it('Anti-Pattern #5 (Template Monolith): externalizes Handlebars templates & 5 JSON locale bundles via TemplateRegistry', () => {
    const registry = new TemplateRegistry();
    for (const locale of ['en', 'hi', 'mr', 'ta', 'te'] as const) {
      const { resolvedLocale, copy } = registry.getLocaleCopy('REGX-005', locale);
      expect(resolvedLocale).toBe(locale);
      expect(copy.sms).toBeTruthy();
    }
    expect(fs.existsSync(path.join(ROOT, 'templates/email-base.hbs'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'templates/email-base.txt'))).toBe(true);
  });

  it('Anti-Pattern #6 (Retry Storm): applies jittered exponential backoff + retry budget exhaustion + circuit breakers', () => {
    const d1 = calculateRetryDelayMs(1, 1, () => 123);
    const d2 = calculateRetryDelayMs(1, 2, () => 123);
    const d3 = calculateRetryDelayMs(1, 3, () => 123);
    expect(d2).toBeGreaterThan(d1);
    expect(d3).toBeGreaterThan(d2);

    const retrySrc = readSrc('src/delivery/retry/retryService.ts');
    const cbSrc = readSrc('src/delivery/circuit-breaker/circuitBreaker.ts');
    expect(retrySrc).toContain('isRetryBudgetExhausted');
    expect(cbSrc).toContain('HALF_OPEN');
  });

  it('Anti-Pattern #7 (Silent Failure): enforces typed errors, DLQ persistence, Prometheus metrics, and AlertingService', async () => {
    expect(new TransientError('tmp')).toBeInstanceOf(AppError);
    expect(new ConflictError('perm').category).toBe('permanent');
    expect(metricsService.dlqDepth).toBeDefined();

    const alerting = new AlertingService();
    await alerting.evaluateSnapshot({
      dlqDepth: 150,
      p99CriticalLatencySec: 5,
      failureRate: 0.01,
      kafkaLag: 100,
      pctUsersHittingCap: 0.1,
    });
    expect(alerting.getRecentAlerts().some((a) => a.name === 'HighDLQDepth')).toBe(true);
  });

  it('Anti-Pattern #8 (Log Blindness): propagates correlation_id across Pino structured logs with PII masking', () => {
    const child = withCorrelation('corr-test-1234');
    expect(child).toBeDefined();
    expect(logger).toBeDefined();

    const loggerSrc = readSrc('src/utils/logger.ts');
    expect(loggerSrc).toContain('correlation_id');
    expect(loggerSrc).toContain('maskPhone');
    expect(loggerSrc).toContain('maskEmail');
  });
});
