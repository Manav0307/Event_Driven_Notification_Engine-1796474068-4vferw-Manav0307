import { DateTime } from 'luxon';
import type Redis from 'ioredis';
import { logger } from '../../utils/logger';
import { ValidationError } from '../../utils/errors';

export interface QuietHoursEvaluation {
  in_quiet_hours: boolean;
  bypassed: boolean;
  bypass_reason?: string;
  release_at_iso?: string;
  queued_count?: number;
  aggregate_morning_digest?: boolean;
}

const MIN_QUIET_HOURS_MINUTES = 6 * 60; // 6 hours minimum per Section A6.3

function parseTimeToMinutes(hhmm: string): number {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!match) {
    throw new ValidationError('Invalid quiet hours format; expected HH:MM', [
      { field: 'quiet_hours', error: `Invalid time "${hhmm}"` },
    ]);
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

export function validateQuietHoursWindow(start: string, end: string): void {
  const startMin = parseTimeToMinutes(start);
  const endMin = parseTimeToMinutes(end);
  const duration = endMin > startMin ? endMin - startMin : 1440 - startMin + endMin;
  if (duration < MIN_QUIET_HOURS_MINUTES) {
    throw new ValidationError('Quiet hours window must be at least 6 hours', [
      { field: 'quiet_hours', error: 'Minimum enforced quiet window is 6 hours' },
    ]);
  }
}

export function isWithinQuietWindow(
  localTime: DateTime,
  quietStart: string,
  quietEnd: string,
): { active: boolean; releaseAtUtc: DateTime } {
  const startMin = parseTimeToMinutes(quietStart);
  const endMin = parseTimeToMinutes(quietEnd);
  const nowMin = localTime.hour * 60 + localTime.minute;

  const endHour = Math.floor(endMin / 60);
  const endMinute = endMin % 60;

  if (startMin > endMin) {
    // Overnight window e.g. 21:00 - 08:00
    const active = nowMin >= startMin || nowMin < endMin;
    let releaseLocal = localTime.set({
      hour: endHour,
      minute: endMinute,
      second: 0,
      millisecond: 0,
    });
    if (nowMin >= startMin) {
      releaseLocal = releaseLocal.plus({ days: 1 });
    }
    return { active, releaseAtUtc: releaseLocal.toUTC() };
  }

  // Same-day window e.g. 01:00 - 07:30
  const active = nowMin >= startMin && nowMin < endMin;
  let releaseLocal = localTime.set({ hour: endHour, minute: endMinute, second: 0, millisecond: 0 });
  if (nowMin >= endMin) {
    releaseLocal = releaseLocal.plus({ days: 1 });
  }
  return { active, releaseAtUtc: releaseLocal.toUTC() };
}

export class QuietHoursService {
  constructor(private readonly redis: Redis | null) {}

  public async evaluateAndQueue(params: {
    userId: string;
    notificationId: string;
    priority: number;
    timezone: string;
    quietStart: string;
    quietEnd: string;
    quietHoursOverride?: boolean;
    now?: Date;
  }): Promise<QuietHoursEvaluation> {
    if (params.priority === 1) {
      return {
        in_quiet_hours: false,
        bypassed: true,
        bypass_reason: 'CRITICAL_EVENT_BYPASS',
      };
    }

    if (params.quietHoursOverride) {
      return {
        in_quiet_hours: false,
        bypassed: true,
        bypass_reason: 'USER_QUIET_HOURS_OVERRIDE',
      };
    }

    const tz = params.timezone || 'Asia/Kolkata';
    const localDt = DateTime.fromJSDate(params.now ?? new Date(), { zone: 'utc' }).setZone(tz);
    const effectiveDt = localDt.isValid
      ? localDt
      : DateTime.fromJSDate(params.now ?? new Date(), { zone: 'Asia/Kolkata' });

    const { active, releaseAtUtc } = isWithinQuietWindow(
      effectiveDt,
      params.quietStart || '21:00',
      params.quietEnd || '08:00',
    );

    if (!active) {
      return {
        in_quiet_hours: false,
        bypassed: false,
      };
    }

    let queuedCount = 1;
    if (this.redis) {
      try {
        const key = `quiet:queue:${params.userId}`;
        await this.redis.zadd(key, releaseAtUtc.toMillis(), params.notificationId);
        await this.redis.expire(key, 86400);
        queuedCount = await this.redis.zcard(key);
      } catch (err) {
        logger.warn({ err }, 'Failed to push quiet-hours notification to Redis sorted set');
      }
    }

    return {
      in_quiet_hours: true,
      bypassed: false,
      release_at_iso: releaseAtUtc.toISO() ?? undefined,
      queued_count: queuedCount,
      aggregate_morning_digest: queuedCount > 5,
    };
  }
}
