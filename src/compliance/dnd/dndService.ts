import type { Knex } from 'knex';
import type Redis from 'ioredis';
import type {
  DndClassification,
  DndRegistryRecord,
  NotificationChannel,
} from '../../database/models/types';
import { EventCode, getEventDefinition } from '../../events/taxonomy';
import { logger } from '../../utils/logger';

export interface DndCheckResult {
  allowed: boolean;
  classification: DndClassification;
  dnd_checked: boolean;
  dnd_check_timestamp: string;
  dnd_result:
    | 'NOT_REGISTERED'
    | 'DND_REGISTERED_BLOCKED'
    | 'DND_EXEMPT_TRANSACTIONAL'
    | 'CATEGORY_1_OPTED_IN'
    | 'NO_WHATSAPP_CONSENT';
  reason?: string;
}

export class DndComplianceService {
  private readonly cacheTtlSeconds = 86400; // 24 hours daily refresh window

  constructor(
    private readonly db: Knex,
    private readonly redis: Redis | null,
  ) {}

  public classifyEvent(eventType: EventCode): DndClassification {
    return getEventDefinition(eventType).dnd_classification;
  }

  public async getDndStatus(phoneHash: string): Promise<DndRegistryRecord | null> {
    const cacheKey = `dnd:registry:${phoneHash}`;
    if (this.redis) {
      try {
        const cached = await this.redis.get(cacheKey);
        if (cached) {
          return JSON.parse(cached) as DndRegistryRecord;
        }
      } catch (err) {
        logger.warn({ err }, 'Redis DND lookup error, falling back to PostgreSQL');
      }
    }

    const row = await this.db<DndRegistryRecord>('dnd_registry')
      .where({ phone_hash: phoneHash })
      .first();

    if (this.redis && row) {
      try {
        await this.redis.set(cacheKey, JSON.stringify(row), 'EX', this.cacheTtlSeconds);
      } catch {
        // Non-fatal cache write failure
      }
    }
    return row ?? null;
  }

  public async recordConsent(params: {
    userId: string;
    channel: NotificationChannel;
    eventCategory?: string;
    consentType: string;
    granted: boolean;
    consentText: string;
    ipAddress?: string;
  }): Promise<void> {
    await this.db('consent_records').insert({
      user_id: params.userId,
      channel: params.channel,
      event_category: params.eventCategory ?? '*',
      consent_type: params.consentType,
      granted: params.granted,
      consent_text: params.consentText,
      ip_address: params.ipAddress ?? null,
    });
  }

  public async hasLatestConsent(userId: string, channel: NotificationChannel): Promise<boolean> {
    const latest = await this.db('consent_records')
      .where({ user_id: userId, channel })
      .orderBy('created_at', 'desc')
      .first<{ granted: boolean } | undefined>();
    return latest?.granted ?? false;
  }

  /**
   * Evaluates TRAI DND & channel consent rules.
   * Should be called during compliance evaluation AND again at the last moment before SMS dispatch.
   */
  public async evaluate(params: {
    userId: string;
    phoneHash: string;
    eventType: EventCode;
    channel: NotificationChannel;
  }): Promise<DndCheckResult> {
    const nowIso = new Date().toISOString();
    const def = getEventDefinition(params.eventType);
    const classification = def.dnd_classification;

    if (params.channel === 'whatsapp') {
      const optedIn = await this.hasLatestConsent(params.userId, 'whatsapp');
      if (!optedIn && !def.is_regulatory_mandate) {
        return {
          allowed: false,
          classification,
          dnd_checked: true,
          dnd_check_timestamp: nowIso,
          dnd_result: 'NO_WHATSAPP_CONSENT',
          reason: 'User has not opted in to WhatsApp Business notifications',
        };
      }
    }

    if (params.channel !== 'sms' && params.channel !== 'ivr_call') {
      return {
        allowed: true,
        classification,
        dnd_checked: true,
        dnd_check_timestamp: nowIso,
        dnd_result: 'NOT_REGISTERED',
      };
    }

    const dndRecord = await this.getDndStatus(params.phoneHash);
    if (!dndRecord || !dndRecord.is_dnd_registered) {
      return {
        allowed: true,
        classification,
        dnd_checked: true,
        dnd_check_timestamp: nowIso,
        dnd_result: 'NOT_REGISTERED',
      };
    }

    if (classification === 'TRANSACTIONAL') {
      return {
        allowed: true,
        classification,
        dnd_checked: true,
        dnd_check_timestamp: nowIso,
        dnd_result: 'DND_EXEMPT_TRANSACTIONAL',
      };
    }

    if (dndRecord.category_1_opted_in) {
      return {
        allowed: true,
        classification,
        dnd_checked: true,
        dnd_check_timestamp: nowIso,
        dnd_result: 'CATEGORY_1_OPTED_IN',
      };
    }

    return {
      allowed: false,
      classification,
      dnd_checked: true,
      dnd_check_timestamp: nowIso,
      dnd_result: 'DND_REGISTERED_BLOCKED',
      reason: 'TRAI DND active without Category 1 opt-in for promotional message',
    };
  }
}
