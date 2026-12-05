import type { Knex } from 'knex';
import type Redis from 'ioredis';
import { encryptPii, hashPiiForLookup } from '../utils/crypto';
import { NotFoundError } from '../utils/errors';

export class PrivacyAndRetentionService {
  constructor(
    private readonly db: Knex,
    private readonly redis: Redis | null,
  ) {}

  /**
   * 90-day data retention policy (Section A10.2):
   * Scrubs personalisation_data and rendered_content older than 90 days
   * while retaining notification metadata for compliance & analytics.
   */
  public async scrubExpiredNotificationContent(retentionDays = 90): Promise<number> {
    const cutoff = new Date(Date.now() - retentionDays * 86400_000);
    const updated = await this.db('notifications')
      .where('created_at', '<', cutoff)
      .whereRaw(`personalisation_data != '{"scrubbed":true}'::jsonb`)
      .update({
        personalisation_data: { scrubbed: true, scrubbed_at: new Date().toISOString() },
        rendered_content: null,
        updated_at: new Date(),
      });
    return updated;
  }

  /**
   * GDPR-style right-to-erasure (Section A10.2):
   * Anonymises user PII, notification payloads, and invalidates user caches.
   */
  public async eraseUserData(userIdParam: string): Promise<{
    user_id: string;
    anonymised_notifications: number;
    erased_at: string;
  }> {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      userIdParam,
    );
    const userQuery = this.db('users');
    const user = isUuid
      ? await userQuery.where({ id: userIdParam }).orWhere({ external_user_id: userIdParam }).first<
          | {
              id: string;
              external_user_id: string;
            }
          | undefined
        >()
      : await userQuery.where({ external_user_id: userIdParam }).first<
          | {
              id: string;
              external_user_id: string;
            }
          | undefined
        >();

    if (!user) {
      throw new NotFoundError(`User not found: ${userIdParam}`);
    }

    const erasedAt = new Date();
    const anonToken = `erased_${user.id.slice(0, 8)}`;
    let anonymisedNotifications = 0;

    await this.db.transaction(async (trx) => {
      await trx('users')
        .where({ id: user.id })
        .update({
          full_name: 'ANONYMISED_USER',
          phone_encrypted: encryptPii('+000000000000'),
          phone_hash: hashPiiForLookup(anonToken),
          email_encrypted: encryptPii(`${anonToken}@anonymised.invalid`),
          email_hash: hashPiiForLookup(`${anonToken}@anonymised.invalid`),
          updated_at: erasedAt,
        });

      await trx('user_preferences').where({ user_id: user.id }).delete();

      anonymisedNotifications = await trx('notifications')
        .where({ user_id: user.id })
        .update({
          personalisation_data: { anonymised: true, erased_at: erasedAt.toISOString() },
          rendered_content: null,
          updated_at: erasedAt,
        });
    });

    if (this.redis) {
      await this.redis
        .del(
          `pref:user:${user.external_user_id}`,
          `pref:user:${user.id}`,
          `ctx:user:${user.external_user_id}`,
        )
        .catch(() => undefined);
    }

    return {
      user_id: user.external_user_id,
      anonymised_notifications: anonymisedNotifications,
      erased_at: erasedAt.toISOString(),
    };
  }
}
