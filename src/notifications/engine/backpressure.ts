import type Redis from 'ioredis';
import { logger } from '../../utils/logger';

export type SystemLoadLevel = 'NORMAL' | 'ELEVATED' | 'CRITICAL_OVERLOAD';

export interface SystemLoadMetrics {
  queuedDepth: number;
  kafkaLag: number;
  dbPoolWaiting: number;
}

export interface BackpressureDecision {
  allowed: boolean;
  loadLevel: SystemLoadLevel;
  action: 'ACCEPT' | 'SHED_TO_DIGEST';
  reason?: string;
}

export interface ManualEscalationTicket {
  notification_id: string;
  event_type: string;
  user_id: string;
  phone_number: string;
  reason: string;
  created_at: string;
}

export class BackpressureController {
  private readonly elevatedQueueThreshold = 5_000;
  private readonly criticalQueueThreshold = 15_000;
  private readonly elevatedLagThreshold = 5_000;
  private readonly criticalLagThreshold = 15_000;
  private readonly manualEscalations: ManualEscalationTicket[] = [];

  constructor(private readonly redis: Redis | null) {}

  public classifyLoad(metrics: SystemLoadMetrics): SystemLoadLevel {
    if (
      metrics.queuedDepth >= this.criticalQueueThreshold ||
      metrics.kafkaLag >= this.criticalLagThreshold ||
      metrics.dbPoolWaiting >= 10
    ) {
      return 'CRITICAL_OVERLOAD';
    }
    if (
      metrics.queuedDepth >= this.elevatedQueueThreshold ||
      metrics.kafkaLag >= this.elevatedLagThreshold ||
      metrics.dbPoolWaiting >= 4
    ) {
      return 'ELEVATED';
    }
    return 'NORMAL';
  }

  /**
   * Robinhood Lesson (Section C4.3):
   * Shed LOW-priority traffic first under overload; NEVER shed CRITICAL or regulatory HIGH alerts.
   */
  public evaluate(params: {
    priority: number;
    isRegulatoryMandate: boolean;
    metrics: SystemLoadMetrics;
  }): BackpressureDecision {
    const loadLevel = this.classifyLoad(params.metrics);

    if (params.priority <= 1 || params.isRegulatoryMandate || params.priority === 2) {
      return { allowed: true, loadLevel, action: 'ACCEPT' };
    }

    if (loadLevel === 'ELEVATED' && params.priority >= 5) {
      return {
        allowed: false,
        loadLevel,
        action: 'SHED_TO_DIGEST',
        reason: 'ELEVATED_LOAD_SHED_LOW_PRIORITY',
      };
    }

    if (loadLevel === 'CRITICAL_OVERLOAD' && params.priority >= 3) {
      return {
        allowed: false,
        loadLevel,
        action: 'SHED_TO_DIGEST',
        reason: 'CRITICAL_OVERLOAD_SHED_NON_URGENT',
      };
    }

    return { allowed: true, loadLevel, action: 'ACCEPT' };
  }

  /**
   * Escalates unacknowledged/failed CRITICAL margin calls to human operations call queue.
   */
  public async enqueueManualCallEscalation(ticket: ManualEscalationTicket): Promise<void> {
    this.manualEscalations.push(ticket);
    logger.error(
      { notification_id: ticket.notification_id, event_type: ticket.event_type },
      'CRITICAL margin call escalated to manual human call queue',
    );
    if (this.redis) {
      try {
        await this.redis.rpush('escalation:manual_calls', JSON.stringify(ticket));
      } catch {
        // Non-fatal; retained in-memory & logged
      }
    }
  }

  public getManualEscalations(): ManualEscalationTicket[] {
    return [...this.manualEscalations];
  }
}
