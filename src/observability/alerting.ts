import { getEnv } from '../config/env';
import { logger } from '../utils/logger';

export type AlertSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM';

export interface AlertEvent {
  name: string;
  severity: AlertSeverity;
  condition: string;
  details: Record<string, unknown>;
  timestamp: string;
}

export class AlertingService {
  private readonly history: AlertEvent[] = [];

  public async triggerAlert(
    name: string,
    severity: AlertSeverity,
    condition: string,
    details: Record<string, unknown>,
  ): Promise<void> {
    const event: AlertEvent = {
      name,
      severity,
      condition,
      details,
      timestamp: new Date().toISOString(),
    };
    this.history.push(event);
    if (this.history.length > 500) {
      this.history.shift();
    }

    if (severity === 'CRITICAL') {
      logger.error({ alert: event }, `CRITICAL ALERT: ${name}`);
    } else {
      logger.warn({ alert: event }, `${severity} ALERT: ${name}`);
    }

    const webhookUrl = getEnv().ALERT_WEBHOOK_URL;
    if (webhookUrl) {
      try {
        await fetch(webhookUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(event),
        });
      } catch (err) {
        logger.warn({ err, alert: name }, 'Failed to deliver alert webhook');
      }
    }
  }

  public evaluateSnapshot(snapshot: {
    dlqDepth: number;
    p99CriticalLatencySec: number;
    failureRate: number;
    kafkaLag: number;
    pctUsersHittingCap: number;
  }): Promise<void[]> {
    const promises: Promise<void>[] = [];
    if (snapshot.dlqDepth > 100) {
      promises.push(
        this.triggerAlert('HighDLQDepth', 'CRITICAL', 'DLQ depth > 100', {
          dlqDepth: snapshot.dlqDepth,
        }),
      );
    }
    if (snapshot.p99CriticalLatencySec > 30) {
      promises.push(
        this.triggerAlert(
          'DeliveryLatencySpike',
          'CRITICAL',
          'P99 latency > 30s for CRITICAL events',
          { p99CriticalLatencySec: snapshot.p99CriticalLatencySec },
        ),
      );
    }
    if (snapshot.failureRate > 0.05) {
      promises.push(
        this.triggerAlert('HighFailureRate', 'HIGH', 'Delivery failure rate > 5%', {
          failureRate: snapshot.failureRate,
        }),
      );
    }
    if (snapshot.kafkaLag > 10000) {
      promises.push(
        this.triggerAlert('KafkaConsumerLag', 'HIGH', 'Consumer lag > 10,000 messages', {
          kafkaLag: snapshot.kafkaLag,
        }),
      );
    }
    if (snapshot.pctUsersHittingCap > 0.5) {
      promises.push(
        this.triggerAlert('FrequencyCapExhaustion', 'MEDIUM', '> 50% of users hitting daily cap', {
          pctUsersHittingCap: snapshot.pctUsersHittingCap,
        }),
      );
    }
    return Promise.all(promises);
  }

  public getRecentAlerts(): AlertEvent[] {
    return [...this.history];
  }
}
