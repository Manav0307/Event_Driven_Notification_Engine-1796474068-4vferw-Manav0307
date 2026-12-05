import type Redis from 'ioredis';
import { DateTime } from 'luxon';
import { isWithinQuietWindow } from '../../compliance/quiet-hours/quietHoursService';
import type { UserSegment } from '../../database/models/types';

export interface OptimalSendWindow {
  optimal_local_hour: number;
  dispatch_immediately: boolean;
  scheduled_at_iso: string;
  reason: string;
}

const SEGMENT_DEFAULT_HOURS: Record<UserSegment, number> = {
  active_trader: 9,
  premium: 10,
  retail: 19,
  passive: 18,
};

export class SendTimeOptimiser {
  private readonly localHourHits = new Map<string, Record<string, number>>();

  constructor(private readonly redis: Redis | null) {}

  public async recordEngagement(
    userId: string,
    timezone = 'Asia/Kolkata',
    engagedAt = new Date(),
  ): Promise<void> {
    const dt = DateTime.fromJSDate(engagedAt, { zone: 'utc' }).setZone(timezone || 'Asia/Kolkata');
    const hourKey = String(dt.isValid ? dt.hour : engagedAt.getUTCHours());

    if (this.redis) {
      try {
        await this.redis.hincrby(`sto:user:${userId}:hours`, hourKey, 1);
        await this.redis.expire(`sto:user:${userId}:hours`, 86400 * 90);
        return;
      } catch {
        // Fallback to local map
      }
    }

    const cur = this.localHourHits.get(userId) ?? {};
    cur[hourKey] = (cur[hourKey] ?? 0) + 1;
    this.localHourHits.set(userId, cur);
  }

  public async getBestLocalHour(
    userId: string,
    segment: UserSegment,
    quietStart = '21:00',
    quietEnd = '08:00',
    timezone = 'Asia/Kolkata',
  ): Promise<number> {
    let histogram: Record<string, string | number> = {};
    if (this.redis) {
      try {
        histogram = await this.redis.hgetall(`sto:user:${userId}:hours`);
      } catch {
        histogram = this.localHourHits.get(userId) ?? {};
      }
    } else {
      histogram = this.localHourHits.get(userId) ?? {};
    }

    let bestHour: number | null = null;
    let bestCount = -1;
    const baseDay = DateTime.now().setZone(timezone || 'Asia/Kolkata');

    for (const [hourStr, rawCount] of Object.entries(histogram)) {
      const hour = Number(hourStr);
      const count = Number(rawCount);
      if (!Number.isInteger(hour) || hour < 0 || hour > 23) continue;
      const candidateDt = baseDay.set({ hour, minute: 30, second: 0 });
      if (isWithinQuietWindow(candidateDt, quietStart, quietEnd).active) continue;
      if (count > bestCount) {
        bestCount = count;
        bestHour = hour;
      }
    }

    return bestHour ?? SEGMENT_DEFAULT_HOURS[segment] ?? 10;
  }

  public async computeSendTime(params: {
    userId: string;
    priority: number;
    segment: UserSegment;
    timezone: string;
    quietStart: string;
    quietEnd: string;
    now?: Date;
  }): Promise<OptimalSendWindow> {
    const now = params.now ?? new Date();
    // Critical & High notifications always bypass STO
    if (params.priority <= 2) {
      return {
        optimal_local_hour: DateTime.fromJSDate(now).setZone(params.timezone).hour,
        dispatch_immediately: true,
        scheduled_at_iso: now.toISOString(),
        reason: 'HIGH_OR_CRITICAL_IMMEDIATE',
      };
    }

    const bestHour = await this.getBestLocalHour(
      params.userId,
      params.segment,
      params.quietStart,
      params.quietEnd,
      params.timezone,
    );

    const localNow = DateTime.fromJSDate(now, { zone: 'utc' }).setZone(
      params.timezone || 'Asia/Kolkata',
    );
    let scheduled = localNow.set({ hour: bestHour, minute: 0, second: 0, millisecond: 0 });
    if (scheduled <= localNow) {
      scheduled = scheduled.plus({ days: 1 });
    }

    return {
      optimal_local_hour: bestHour,
      dispatch_immediately: localNow.hour === bestHour,
      scheduled_at_iso: scheduled.toUTC().toISO() ?? now.toISOString(),
      reason: 'HISTORICAL_ENGAGEMENT_OPTIMISED',
    };
  }
}
