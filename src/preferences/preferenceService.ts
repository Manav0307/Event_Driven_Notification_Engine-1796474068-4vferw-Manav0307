import type { Knex } from 'knex';
import type Redis from 'ioredis';
import type {
  DigestMode,
  NotificationChannel,
  UserPreferenceRecord,
  UserSegment,
} from '../database/models/types';
import {
  EventCategory,
  EventCode,
  getAllEventDefinitions,
  getEventDefinition,
  getRegulatoryOverridesByCategory,
} from '../events/taxonomy';
import { NotFoundError } from '../utils/errors';
import { logger } from '../utils/logger';

const CATEGORIES: EventCategory[] = ['TXNX', 'RISK', 'SIPX', 'MKTX', 'REGX'];
const USER_CONFIGURABLE_CHANNELS: Array<'sms' | 'email' | 'push' | 'whatsapp' | 'in_app'> = [
  'sms',
  'email',
  'push',
  'whatsapp',
  'in_app',
];

export interface CategoryPreferenceView {
  category: EventCategory;
  channels: Record<'sms' | 'email' | 'push' | 'whatsapp' | 'in_app', boolean>;
  digest_mode: DigestMode;
}

export interface UserPreferencesResponse {
  user_id: string;
  global_preferences: {
    quiet_hours: {
      start: string;
      end: string;
      timezone: string;
    };
    language: string;
    digest_mode: DigestMode;
  };
  category_preferences: CategoryPreferenceView[];
  regulatory_overrides: Array<{
    event_type: EventCode;
    channels: NotificationChannel[];
    cannot_disable: boolean;
  }>;
  updated_at: string;
}

export interface UpdateCategoryPreferenceInput {
  category: EventCategory;
  channels: Record<'sms' | 'email' | 'push' | 'whatsapp' | 'in_app', boolean>;
  digest_mode: DigestMode;
}

export interface UpdatePreferenceResponse {
  status: 'updated';
  category: EventCategory;
  warnings: string[];
  cache_invalidated: boolean;
  updated_at: string;
}

const LAYER1_SYSTEM_DEFAULTS: Record<
  EventCategory,
  {
    channels: Record<'sms' | 'email' | 'push' | 'whatsapp' | 'in_app', boolean>;
    digest_mode: DigestMode;
  }
> = {
  TXNX: {
    channels: { sms: true, email: true, push: true, whatsapp: false, in_app: true },
    digest_mode: 'immediate',
  },
  RISK: {
    channels: { sms: true, email: true, push: true, whatsapp: true, in_app: true },
    digest_mode: 'immediate',
  },
  SIPX: {
    channels: { sms: true, email: true, push: true, whatsapp: true, in_app: true },
    digest_mode: 'immediate',
  },
  MKTX: {
    channels: { sms: false, email: true, push: true, whatsapp: false, in_app: true },
    digest_mode: 'daily',
  },
  REGX: {
    channels: { sms: true, email: true, push: true, whatsapp: false, in_app: true },
    digest_mode: 'immediate',
  },
};

export function applySegmentOverrides(
  base: CategoryPreferenceView,
  segment: UserSegment,
): CategoryPreferenceView {
  const copy: CategoryPreferenceView = {
    category: base.category,
    channels: { ...base.channels },
    digest_mode: base.digest_mode,
  };

  if (segment === 'premium') {
    if (copy.category === 'TXNX' || copy.category === 'RISK' || copy.category === 'SIPX') {
      copy.channels.whatsapp = true;
    }
  } else if (segment === 'active_trader') {
    if (copy.category === 'MKTX') {
      copy.channels.push = true;
      copy.digest_mode = 'immediate';
    }
  } else if (segment === 'passive') {
    if (copy.category === 'MKTX') {
      copy.channels.sms = false;
      copy.digest_mode = 'daily';
    }
  }
  return copy;
}

export class PreferenceService {
  private readonly cacheTtlSeconds = 3600;
  private readonly inMemoryChangeCounts = new Map<string, Record<string, number>>();

  constructor(
    private readonly db: Knex,
    private readonly redis: Redis | null,
  ) {}

  private cacheKey(externalOrUuid: string): string {
    return `pref:user:${externalOrUuid}`;
  }

  private async findUser(userIdParam: string): Promise<{
    id: string;
    external_user_id: string;
    preferred_language: string;
    timezone: string;
    segment: UserSegment;
    quiet_hours_start: string;
    quiet_hours_end: string;
    updated_at: Date;
  }> {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      userIdParam,
    );
    const query = this.db('users');
    const row = isUuid
      ? await query.where({ id: userIdParam }).orWhere({ external_user_id: userIdParam }).first()
      : await query.where({ external_user_id: userIdParam }).first();

    if (!row) {
      throw new NotFoundError(`User not found: ${userIdParam}`);
    }
    return row;
  }

  public async getPreferences(userIdParam: string): Promise<UserPreferencesResponse> {
    if (this.redis) {
      try {
        const cached = await this.redis.get(this.cacheKey(userIdParam));
        if (cached) {
          return JSON.parse(cached) as UserPreferencesResponse;
        }
      } catch (err) {
        logger.warn({ err }, 'Redis preference cache read failed; falling back to DB');
      }
    }

    const user = await this.findUser(userIdParam);
    const dbRows = await this.db<UserPreferenceRecord>('user_preferences').where({
      user_id: user.id,
    });

    // Migrate on first access if user has no explicit rows yet
    if (dbRows.length === 0) {
      await this.initializeDefaultPreferences(user.id, user.segment);
    }

    const refreshedRows =
      dbRows.length > 0
        ? dbRows
        : await this.db<UserPreferenceRecord>('user_preferences').where({ user_id: user.id });

    const categoryPreferences: CategoryPreferenceView[] = CATEGORIES.map((cat) => {
      const layer1 = LAYER1_SYSTEM_DEFAULTS[cat];
      const layer2 = applySegmentOverrides(
        { category: cat, channels: { ...layer1.channels }, digest_mode: layer1.digest_mode },
        user.segment,
      );

      const catRows = refreshedRows.filter((r) => r.event_category === cat && r.event_type === '*');
      if (catRows.length > 0) {
        for (const r of catRows) {
          if (
            r.channel === 'sms' ||
            r.channel === 'email' ||
            r.channel === 'push' ||
            r.channel === 'whatsapp' ||
            r.channel === 'in_app'
          ) {
            layer2.channels[r.channel] = r.enabled;
          }
          layer2.digest_mode = r.digest_mode;
        }
      }
      return layer2;
    });

    const latestUpdate =
      refreshedRows.reduce<number>(
        (max, r) => Math.max(max, new Date(r.updated_at).getTime()),
        new Date(user.updated_at).getTime(),
      ) || Date.now();

    const response: UserPreferencesResponse = {
      user_id: user.external_user_id,
      global_preferences: {
        quiet_hours: {
          start: user.quiet_hours_start,
          end: user.quiet_hours_end,
          timezone: user.timezone,
        },
        language: user.preferred_language,
        digest_mode: 'none',
      },
      category_preferences: categoryPreferences,
      regulatory_overrides: getRegulatoryOverridesByCategory().map((o) => ({
        event_type: o.event_type,
        channels: o.channels,
        cannot_disable: o.cannot_disable,
      })),
      updated_at: new Date(latestUpdate).toISOString(),
    };

    if (this.redis) {
      try {
        await this.redis.set(
          this.cacheKey(user.external_user_id),
          JSON.stringify(response),
          'EX',
          this.cacheTtlSeconds,
        );
      } catch (err) {
        logger.warn({ err }, 'Redis preference cache write failed');
      }
    }

    return response;
  }

  private async initializeDefaultPreferences(userId: string, segment: UserSegment): Promise<void> {
    const inserts = [];
    for (const cat of CATEGORIES) {
      const resolved = applySegmentOverrides(
        {
          category: cat,
          channels: { ...LAYER1_SYSTEM_DEFAULTS[cat].channels },
          digest_mode: LAYER1_SYSTEM_DEFAULTS[cat].digest_mode,
        },
        segment,
      );
      for (const ch of USER_CONFIGURABLE_CHANNELS) {
        inserts.push({
          user_id: userId,
          event_category: cat,
          event_type: '*',
          channel: ch,
          enabled: resolved.channels[ch],
          quiet_hours_override: false,
          digest_mode: resolved.digest_mode,
        });
      }
    }
    await this.db('user_preferences').insert(inserts).onConflict().ignore();
  }

  public async updateCategoryPreferences(
    userIdParam: string,
    input: UpdateCategoryPreferenceInput,
  ): Promise<UpdatePreferenceResponse> {
    const user = await this.findUser(userIdParam);
    const now = new Date();
    const warnings: string[] = [];

    const regOverrides = getRegulatoryOverridesByCategory().filter(
      (r) => r.category === input.category,
    );
    const categoryEvents = getAllEventDefinitions().filter((e) => e.category === input.category);

    for (const ch of USER_CONFIGURABLE_CHANNELS) {
      if (!input.channels[ch]) {
        const affectedReg = regOverrides.filter((r) => r.channels.includes(ch));
        if (affectedReg.length > 0) {
          const codes = affectedReg.map((a) => a.event_type).join(', ');
          warnings.push(
            `${ch.toUpperCase()} disabled for ${input.category} — regulatory notifications (${codes}) in this category will still be delivered via mandatory channels.`,
          );
        } else {
          const optionalCodes = categoryEvents
            .filter((e) => !e.is_regulatory_mandate && e.channels.includes(ch))
            .map((e) => e.code);
          if (optionalCodes.length > 0) {
            warnings.push(
              `${ch.toUpperCase()} disabled for ${input.category} — you will not receive ${optionalCodes.join(', ')} via ${ch}. Regulatory notifications in this category will still be delivered via mandatory channels.`,
            );
          }
        }
      }
    }

    const rows = USER_CONFIGURABLE_CHANNELS.map((ch) => ({
      user_id: user.id,
      event_category: input.category,
      event_type: '*',
      channel: ch,
      enabled: input.channels[ch],
      quiet_hours_override: false,
      digest_mode: input.digest_mode,
      updated_at: now,
    }));

    await this.db('user_preferences')
      .insert(rows)
      .onConflict(['user_id', 'event_category', 'event_type', 'channel'])
      .merge(['enabled', 'digest_mode', 'updated_at']);

    const memCat = this.inMemoryChangeCounts.get(input.category) ?? {};
    for (const ch of USER_CONFIGURABLE_CHANNELS) {
      const field = `${ch}:${input.channels[ch] ? 'enabled' : 'disabled'}`;
      memCat[field] = (memCat[field] ?? 0) + 1;
    }
    this.inMemoryChangeCounts.set(input.category, memCat);

    let cacheInvalidated = false;
    if (this.redis) {
      try {
        await this.redis.del(this.cacheKey(user.external_user_id), this.cacheKey(user.id));
        // Track preference change analytics
        for (const ch of USER_CONFIGURABLE_CHANNELS) {
          await this.redis.hincrby(
            `analytics:pref_changes:${input.category}`,
            `${ch}:${input.channels[ch] ? 'enabled' : 'disabled'}`,
            1,
          );
        }
        cacheInvalidated = true;
      } catch (err) {
        logger.warn({ err }, 'Redis cache invalidation failed during preference update');
      }
    }

    return {
      status: 'updated',
      category: input.category,
      warnings,
      cache_invalidated: cacheInvalidated,
      updated_at: now.toISOString(),
    };
  }

  /**
   * Resolves effective channels & digest mode for a specific event using the 4-layer hierarchy:
   * Layer 1 (System) -> Layer 2 (Segment) -> Layer 3 (User) -> Layer 4 (Regulatory Override).
   */
  public async resolveEffectiveChannels(
    userIdParam: string,
    eventType: EventCode,
  ): Promise<{
    channels: NotificationChannel[];
    digest_mode: DigestMode;
    regulatory_override_applied: boolean;
  }> {
    const def = getEventDefinition(eventType);
    const prefs = await this.getPreferences(userIdParam);
    const catPref = prefs.category_preferences.find((c) => c.category === def.category);

    const selected = new Set<NotificationChannel>();
    for (const ch of def.channels) {
      if (ch === 'ivr_call' || ch === 'webhook') {
        selected.add(ch);
      } else if (catPref ? catPref.channels[ch] : true) {
        selected.add(ch);
      }
    }

    let regulatoryOverrideApplied = false;
    if (def.is_regulatory_mandate) {
      for (const mandatory of def.mandatory_channels) {
        if (!selected.has(mandatory)) {
          regulatoryOverrideApplied = true;
        }
        selected.add(mandatory);
      }
      if (def.mandatory_channels.length > 0) {
        regulatoryOverrideApplied = true;
      }
    }

    return {
      channels: Array.from(selected),
      digest_mode: def.is_regulatory_mandate ? 'immediate' : (catPref?.digest_mode ?? 'immediate'),
      regulatory_override_applied: regulatoryOverrideApplied,
    };
  }

  /**
   * Returns aggregated preference-change counters by category & channel action (Day 5 Analytics).
   */
  public async getPreferenceChangeAnalytics(): Promise<{
    by_category: Record<string, Record<string, number>>;
    most_changed_category: string | null;
  }> {
    const categories: EventCategory[] = ['TXNX', 'RISK', 'SIPX', 'MKTX', 'REGX'];
    const byCategory: Record<string, Record<string, number>> = {};

    for (const cat of categories) {
      let counts: Record<string, number> = { ...(this.inMemoryChangeCounts.get(cat) ?? {}) };
      if (this.redis) {
        try {
          const redisCounts = await this.redis.hgetall(`analytics:pref_changes:${cat}`);
          if (redisCounts && Object.keys(redisCounts).length > 0) {
            counts = {};
            for (const [k, v] of Object.entries(redisCounts)) {
              counts[k] = Number(v) || 0;
            }
          }
        } catch {
          // Fallback to in-memory counts
        }
      }
      if (Object.keys(counts).length > 0) {
        byCategory[cat] = counts;
      }
    }

    let topCategory: string | null = null;
    let topTotal = 0;
    for (const [cat, actions] of Object.entries(byCategory)) {
      const total = Object.values(actions).reduce((s, n) => s + n, 0);
      if (total > topTotal) {
        topTotal = total;
        topCategory = cat;
      }
    }

    return {
      by_category: byCategory,
      most_changed_category: topCategory,
    };
  }
}
