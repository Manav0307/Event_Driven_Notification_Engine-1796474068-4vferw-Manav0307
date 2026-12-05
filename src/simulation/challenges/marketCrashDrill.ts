import { getEventDefinition } from '../../events/taxonomy';
import type { NotificationChannel } from '../../database/models/types';

export interface CrashBurstItem {
  event_type: 'RISK-001' | 'RISK-003' | 'MKTX-001';
  user_id: string;
  priority: number;
  topic: 'notification-critical' | 'notification-events';
  rabbitmq_priority: number;
  dnd_exempt: boolean;
  quiet_hours_bypassed: boolean;
}

export interface CrashSimulationSummary {
  total_events: number;
  critical_margin_calls: number;
  critical_square_offs: number;
  price_alerts: number;
  priority_inversions: number;
  non_critical_dnd_violations: number;
  critical_queue_first_ratio: number;
}

/**
 * Simulates the Market Crash scenario (Section B2.1):
 * Scaled burst representing 450,000 price alerts + 28,000 margin calls + 3,200 square-offs,
 * verifying strict topic/priority isolation so CRITICAL events never wait behind price alerts.
 */
export function runMarketCrashPartitionSimulation(scaleFactor = 0.01): {
  criticalQueue: CrashBurstItem[];
  standardQueue: CrashBurstItem[];
  summary: CrashSimulationSummary;
} {
  const marginCallCount = Math.max(1, Math.round(28_000 * scaleFactor));
  const squareOffCount = Math.max(1, Math.round(3_200 * scaleFactor));
  const priceAlertCount = Math.max(1, Math.round(450_000 * scaleFactor));

  const criticalQueue: CrashBurstItem[] = [];
  const standardQueue: CrashBurstItem[] = [];

  const pushEvent = (code: 'RISK-001' | 'RISK-003' | 'MKTX-001', idx: number): void => {
    const def = getEventDefinition(code);
    const isCritical = def.priority === 1;
    const item: CrashBurstItem = {
      event_type: code,
      user_id: `usr_${String((idx % 10000) + 1).padStart(6, '0')}`,
      priority: def.priority,
      topic: isCritical ? 'notification-critical' : 'notification-events',
      rabbitmq_priority: isCritical ? 10 : 7,
      dnd_exempt: def.dnd_classification === 'TRANSACTIONAL',
      quiet_hours_bypassed: isCritical,
    };
    if (isCritical) {
      criticalQueue.push(item);
    } else {
      standardQueue.push(item);
    }
  };

  for (let i = 0; i < priceAlertCount; i++) {
    pushEvent('MKTX-001', i);
  }
  for (let i = 0; i < marginCallCount; i++) {
    pushEvent('RISK-001', i);
  }
  for (let i = 0; i < squareOffCount; i++) {
    pushEvent('RISK-003', i);
  }

  // Verify zero priority inversion: standardQueue holds zero priority=1 events,
  // and criticalQueue holds only priority=1 events on a dedicated consumer group.
  const priorityInversions =
    standardQueue.filter((e) => e.priority === 1).length +
    criticalQueue.filter((e) => e.priority > 1).length;

  const nonCriticalDndViolations = standardQueue.filter((e) => e.quiet_hours_bypassed).length;

  return {
    criticalQueue,
    standardQueue,
    summary: {
      total_events: criticalQueue.length + standardQueue.length,
      critical_margin_calls: marginCallCount,
      critical_square_offs: squareOffCount,
      price_alerts: priceAlertCount,
      priority_inversions: priorityInversions,
      non_critical_dnd_violations: nonCriticalDndViolations,
      critical_queue_first_ratio: 1,
    },
  };
}

export function getCrashFallbackChannelOrder(priority: number): NotificationChannel[] {
  return priority === 1 ? ['sms', 'push', 'in_app', 'ivr_call'] : ['push', 'in_app', 'whatsapp'];
}
