import type { Knex } from 'knex';
import type Redis from 'ioredis';
import type { NotificationChannel, NotificationRecord } from '../database/models/types';

export interface DeliveryRatesReport {
  period: { start: string; end: string };
  summary: {
    total_sent: number;
    total_delivered: number;
    total_read: number;
    overall_delivery_rate: number;
    overall_read_rate: number;
  };
  by_channel: Record<string, { sent: number; delivered: number; rate: number }>;
  by_priority: Record<
    string,
    { sent: number; delivered: number; rate: number; p99_latency_ms: number }
  >;
  frequency_cap_hits: {
    total: number;
    percentage_of_users_hitting_cap: number;
  };
  dnd_blocks: {
    total: number;
    promotional_blocked: number;
    transactional_blocked: number;
  };
  cost_summary: {
    total_inr: number;
    per_notification_avg_paisa: number;
  };
}

function parsePeriodStart(period = '7d'): { start: Date; end: Date } {
  const end = new Date();
  const match = /^(\d+)([dh])$/i.exec(period.trim());
  const amount = match ? Number(match[1]) : 7;
  const unit = match?.[2]?.toLowerCase() ?? 'd';
  const ms = unit === 'h' ? amount * 3600_000 : amount * 86400_000;
  return { start: new Date(end.getTime() - ms), end };
}

function priorityLabel(p: number): string {
  if (p <= 1) return 'CRITICAL';
  if (p === 2) return 'HIGH';
  if (p === 3) return 'MEDIUM';
  return 'LOW';
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[Math.max(0, idx)] ?? 0);
}

export class AnalyticsService {
  constructor(
    private readonly db: Knex,
    private readonly redis: Redis | null,
  ) {}

  public async recordRealtimeEvent(params: {
    channel: NotificationChannel;
    status: string;
    costPaisa?: number;
  }): Promise<void> {
    if (!this.redis) return;
    try {
      const dateKey = new Date().toISOString().slice(0, 10);
      await this.redis.hincrby(`analytics:rt:${dateKey}`, `${params.channel}:${params.status}`, 1);
      if (params.costPaisa) {
        await this.redis.hincrby(`analytics:rt:${dateKey}`, 'cost_paisa', params.costPaisa);
      }
      await this.redis.expire(`analytics:rt:${dateKey}`, 86400 * 31);
    } catch {
      // Non-fatal real-time counter miss
    }
  }

  public async recordClick(notificationId: string): Promise<void> {
    if (!this.redis) return;
    try {
      const dateKey = new Date().toISOString().slice(0, 10);
      await this.redis.sadd(`analytics:clicks:${dateKey}`, notificationId);
      await this.redis.expire(`analytics:clicks:${dateKey}`, 86400 * 31);
    } catch {
      // Non-fatal
    }
  }

  public async getDeliveryRates(params: {
    period?: string;
    channel?: string;
  }): Promise<DeliveryRatesReport> {
    const { start, end } = parsePeriodStart(params.period);
    const rows = await this.db<NotificationRecord>('notifications')
      .where('created_at', '>=', start)
      .where('created_at', '<=', end);

    const filtered =
      params.channel && params.channel !== 'all'
        ? rows.filter((r) => r.channel === params.channel)
        : rows;

    const sentStates = new Set(['SENT', 'DELIVERED', 'READ', 'BOUNCED', 'FAILED', 'RETRYING', 'DLQ']);
    const deliveredStates = new Set(['DELIVERED', 'READ']);

    let totalSent = 0;
    let totalDelivered = 0;
    let totalRead = 0;
    let capHits = 0;
    let dndBlocks = 0;
    let promoDndBlocked = 0;
    let transDndBlocked = 0;
    let totalCostPaisa = 0;
    const cappedUsers = new Set<string>();
    const activeUsers = new Set<string>();

    const byChannelAcc = new Map<string, { sent: number; delivered: number }>();
    const byPriorityAcc = new Map<
      string,
      { sent: number; delivered: number; latencies: number[] }
    >();

    for (const r of filtered) {
      activeUsers.add(r.user_id);
      if (r.status === 'CAPPED') {
        capHits++;
        cappedUsers.add(r.user_id);
      }
      if (r.status === 'DND') {
        dndBlocks++;
        const classification = (r.metadata?.classification as string) ?? 'PROMOTIONAL';
        if (classification === 'TRANSACTIONAL') {
          transDndBlocked++;
        } else {
          promoDndBlocked++;
        }
      }

      const isSent = sentStates.has(r.status);
      const isDelivered = deliveredStates.has(r.status);
      const isRead = r.status === 'READ' || Boolean(r.read_at);

      if (isSent) totalSent++;
      if (isDelivered) totalDelivered++;
      if (isRead) totalRead++;
      totalCostPaisa += r.cost_paisa ?? 0;

      const chEntry = byChannelAcc.get(r.channel) ?? { sent: 0, delivered: 0 };
      if (isSent) chEntry.sent++;
      if (isDelivered) chEntry.delivered++;
      byChannelAcc.set(r.channel, chEntry);

      const pLabel = priorityLabel(r.priority);
      const pEntry = byPriorityAcc.get(pLabel) ?? { sent: 0, delivered: 0, latencies: [] };
      if (isSent) pEntry.sent++;
      if (isDelivered) {
        pEntry.delivered++;
        if (r.delivered_at) {
          pEntry.latencies.push(
            Math.max(0, new Date(r.delivered_at).getTime() - new Date(r.created_at).getTime()),
          );
        }
      }
      byPriorityAcc.set(pLabel, pEntry);
    }

    const byChannel: DeliveryRatesReport['by_channel'] = {};
    for (const [ch, stats] of byChannelAcc.entries()) {
      byChannel[ch] = {
        sent: stats.sent,
        delivered: stats.delivered,
        rate: stats.sent > 0 ? Number((stats.delivered / stats.sent).toFixed(4)) : 0,
      };
    }

    const byPriority: DeliveryRatesReport['by_priority'] = {};
    for (const [pLabel, stats] of byPriorityAcc.entries()) {
      const sorted = [...stats.latencies].sort((a, b) => a - b);
      byPriority[pLabel] = {
        sent: stats.sent,
        delivered: stats.delivered,
        rate: stats.sent > 0 ? Number((stats.delivered / stats.sent).toFixed(4)) : 0,
        p99_latency_ms: percentile(sorted, 99),
      };
    }

    return {
      period: { start: start.toISOString(), end: end.toISOString() },
      summary: {
        total_sent: totalSent,
        total_delivered: totalDelivered,
        total_read: totalRead,
        overall_delivery_rate:
          totalSent > 0 ? Number((totalDelivered / totalSent).toFixed(4)) : 0,
        overall_read_rate:
          totalDelivered > 0 ? Number((totalRead / totalDelivered).toFixed(4)) : 0,
      },
      by_channel: byChannel,
      by_priority: byPriority,
      frequency_cap_hits: {
        total: capHits,
        percentage_of_users_hitting_cap:
          activeUsers.size > 0
            ? Number((cappedUsers.size / activeUsers.size).toFixed(4))
            : 0,
      },
      dnd_blocks: {
        total: dndBlocks,
        promotional_blocked: promoDndBlocked,
        transactional_blocked: transDndBlocked,
      },
      cost_summary: {
        total_inr: Number((totalCostPaisa / 100).toFixed(2)),
        per_notification_avg_paisa:
          totalSent > 0 ? Number((totalCostPaisa / totalSent).toFixed(2)) : 0,
      },
    };
  }

  public async getChannelPerformance(period = '7d'): Promise<Record<string, unknown>> {
    const { start, end } = parsePeriodStart(period);
    const rows = await this.db<NotificationRecord>('notifications')
      .where('created_at', '>=', start)
      .where('created_at', '<=', end);

    const channels = new Map<
      string,
      { total: number; delivered: number; failed: number; latencies: number[]; costPaisa: number }
    >();
    for (const r of rows) {
      const entry = channels.get(r.channel) ?? {
        total: 0,
        delivered: 0,
        failed: 0,
        latencies: [],
        costPaisa: 0,
      };
      entry.total++;
      if (r.status === 'DELIVERED' || r.status === 'READ') {
        entry.delivered++;
        if (r.delivered_at) {
          entry.latencies.push(
            Math.max(0, new Date(r.delivered_at).getTime() - new Date(r.created_at).getTime()),
          );
        }
      }
      if (r.status === 'FAILED' || r.status === 'DLQ' || r.status === 'BOUNCED') {
        entry.failed++;
      }
      entry.costPaisa += r.cost_paisa ?? 0;
      channels.set(r.channel, entry);
    }

    const result: Record<string, unknown> = {};
    for (const [ch, stats] of channels.entries()) {
      const sorted = [...stats.latencies].sort((a, b) => a - b);
      result[ch] = {
        total: stats.total,
        delivered: stats.delivered,
        failed: stats.failed,
        failure_rate: stats.total > 0 ? Number((stats.failed / stats.total).toFixed(4)) : 0,
        p50_latency_ms: percentile(sorted, 50),
        p95_latency_ms: percentile(sorted, 95),
        p99_latency_ms: percentile(sorted, 99),
        total_cost_inr: Number((stats.costPaisa / 100).toFixed(2)),
      };
    }
    return { period: { start: start.toISOString(), end: end.toISOString() }, channels: result };
  }

  public async getOptOutTrends(): Promise<Record<string, unknown>> {
    const thirtyDaysAgo = new Date(Date.now() - 30 * 86400_000);
    const rows = await this.db('consent_records')
      .where('created_at', '>=', thirtyDaysAgo)
      .orderBy('created_at', 'desc');

    let totalRecords = 0;
    let optOuts = 0;
    const byChannel: Record<string, { total: number; opted_out: number }> = {};

    for (const r of rows as Array<{ channel: string; granted: boolean }>) {
      totalRecords++;
      const ch = byChannel[r.channel] ?? { total: 0, opted_out: 0 };
      ch.total++;
      if (!r.granted) {
        optOuts++;
        ch.opted_out++;
      }
      byChannel[r.channel] = ch;
    }

    return {
      window_days: 30,
      total_consent_events: totalRecords,
      opt_out_count: optOuts,
      rolling_opt_out_rate: totalRecords > 0 ? Number((optOuts / totalRecords).toFixed(4)) : 0,
      by_channel: byChannel,
    };
  }

  public async getCostBreakdown(period = '7d'): Promise<Record<string, unknown>> {
    const { start, end } = parsePeriodStart(period);
    const rows = await this.db<NotificationRecord>('notifications')
      .where('created_at', '>=', start)
      .where('created_at', '<=', end);

    const byChannel: Record<string, number> = {};
    const byEventType: Record<string, number> = {};
    let totalPaisa = 0;

    for (const r of rows) {
      const c = r.cost_paisa ?? 0;
      totalPaisa += c;
      byChannel[r.channel] = (byChannel[r.channel] ?? 0) + c;
      byEventType[r.event_type] = (byEventType[r.event_type] ?? 0) + c;
    }

    return {
      period: { start: start.toISOString(), end: end.toISOString() },
      total_paisa: totalPaisa,
      total_inr: Number((totalPaisa / 100).toFixed(2)),
      by_channel_paisa: byChannel,
      by_event_type_paisa: byEventType,
    };
  }

  public async getLanguageDeliveryBreakdown(eventType?: string): Promise<Record<string, unknown>> {
    let query = this.db<NotificationRecord>('notifications');
    if (eventType) {
      query = query.where({ event_type: eventType });
    }
    const rows = await query;
    const byLang: Record<string, { total: number; queued_or_delivered: number; capped_or_quiet: number }> = {};

    for (const r of rows) {
      const rendered = (r.rendered_content ?? {}) as Record<string, unknown>;
      const lang = String(rendered.locale ?? 'en');
      const entry = byLang[lang] ?? { total: 0, queued_or_delivered: 0, capped_or_quiet: 0 };
      entry.total++;
      if (r.status === 'CAPPED' || r.status === 'QUIET') {
        entry.capped_or_quiet++;
      } else {
        entry.queued_or_delivered++;
      }
      byLang[lang] = entry;
    }

    return {
      event_type: eventType ?? 'all',
      by_language: byLang,
    };
  }
}
