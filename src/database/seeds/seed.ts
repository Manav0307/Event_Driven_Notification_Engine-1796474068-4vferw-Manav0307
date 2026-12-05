import { v4 as uuidv4 } from 'uuid';
import { closeDb, getDb } from '../client';
import { encryptPii, hashPiiForLookup } from '../../utils/crypto';
import { logger } from '../../utils/logger';
import type { SupportedLocale, UserSegment } from '../models/types';

const LOCALES: SupportedLocale[] = ['en', 'hi', 'mr', 'ta', 'te'];
const SEGMENTS: UserSegment[] = ['retail', 'active_trader', 'premium', 'passive'];
const CATEGORIES = ['TXNX', 'RISK', 'SIPX', 'MKTX', 'REGX'] as const;
const CHANNELS = ['sms', 'email', 'push', 'whatsapp', 'in_app'] as const;

function pickLocale(idx: number): SupportedLocale {
  // Weighted mix: 45% en, 25% hi, 12% mr, 10% ta, 8% te
  const mod = idx % 100;
  if (mod < 45) return 'en';
  if (mod < 70) return 'hi';
  if (mod < 82) return 'mr';
  if (mod < 92) return 'ta';
  return 'te';
}

function pickSegment(idx: number): UserSegment {
  return SEGMENTS[idx % SEGMENTS.length] ?? 'retail';
}

export async function runSeed(userCount = 1000): Promise<void> {
  const db = getDb();
  logger.info({ userCount }, 'Starting database seed');

  const existing = await db('users').count<{ count: string }[]>('* as count');
  const currentCount = Number(existing[0]?.count ?? 0);
  if (currentCount >= userCount) {
    logger.info({ currentCount }, 'Users already seeded, skipping user creation');
  } else {
    const batchSize = 200;
    for (let offset = 0; offset < userCount; offset += batchSize) {
      const userRows = [];
      const dndRows = [];
      const consentRows = [];
      const prefRows = [];

      const limit = Math.min(batchSize, userCount - offset);
      for (let i = 0; i < limit; i++) {
        const idx = offset + i + 1;
        const userId = uuidv4();
        const phone = `+9198${String(10000000 + idx).padStart(8, '0')}`;
        const email = `investor${idx}@zethetawealth.test`;
        const phoneHash = hashPiiForLookup(phone);
        const emailHash = hashPiiForLookup(email);
        const locale = pickLocale(idx);
        const segment = pickSegment(idx);

        userRows.push({
          id: userId,
          external_user_id:
            idx === 1
              ? 'usr_a1b2c3d4-e5f6-7890-abcd-ef1234567890'
              : `usr_${String(idx).padStart(6, '0')}`,
          phone_encrypted: encryptPii(phone),
          phone_hash: phoneHash,
          email_encrypted: encryptPii(email),
          email_hash: emailHash,
          full_name: `Investor User ${idx}`,
          preferred_language: locale,
          timezone: 'Asia/Kolkata',
          segment,
          quiet_hours_start: idx % 5 === 0 ? '22:00' : '21:00',
          quiet_hours_end: idx % 5 === 0 ? '07:30' : '08:00',
        });

        // ~30% DND registered; 10% opted into Category 1 Financial
        const isDnd = idx % 10 < 3;
        if (isDnd) {
          dndRows.push({
            phone_hash: phoneHash,
            is_dnd_registered: true,
            category_1_opted_in: idx % 10 === 0,
            source: 'TRAI_SEED',
          });
        }

        // Consent records for SMS & WhatsApp
        consentRows.push({
          id: uuidv4(),
          user_id: userId,
          channel: 'sms',
          event_category: '*',
          consent_type: 'TRAI_CATEGORY_1',
          granted: !isDnd || idx % 10 === 0,
          consent_text: 'I consent to receive financial updates via SMS.',
          ip_address: '127.0.0.1',
        });

        consentRows.push({
          id: uuidv4(),
          user_id: userId,
          channel: 'whatsapp',
          event_category: '*',
          consent_type: 'WHATSAPP_OPT_IN',
          granted: idx % 2 === 0,
          consent_text: 'I opt in to Zetheta Wealth WhatsApp notifications.',
          ip_address: '127.0.0.1',
        });

        // Varied default explicit preferences for first 200 users
        if (idx <= 200) {
          for (const category of CATEGORIES) {
            for (const channel of CHANNELS) {
              prefRows.push({
                user_id: userId,
                event_category: category,
                event_type: '*',
                channel,
                enabled: !(category === 'MKTX' && channel === 'sms'),
                quiet_hours_override: false,
                digest_mode: category === 'MKTX' ? 'daily' : 'immediate',
              });
            }
          }
        }
      }

      await db('users').insert(userRows).onConflict('external_user_id').ignore();
      if (dndRows.length > 0) {
        await db('dnd_registry').insert(dndRows).onConflict('phone_hash').ignore();
      }
      if (consentRows.length > 0) {
        await db('consent_records').insert(consentRows);
      }
      if (prefRows.length > 0) {
        await db('user_preferences').insert(prefRows).onConflict().ignore();
      }
    }
    logger.info(
      { userCount, locales: LOCALES },
      'Seeded users, DND registry, consents, and preferences',
    );
  }

  // Seed baseline delivery providers (used in Phase 2 routing/cost selection)
  await db('delivery_providers')
    .insert([
      {
        name: 'msg91',
        channel: 'sms',
        priority_order: 1,
        cost_paisa_default: 18,
        rate_limit_per_sec: 500,
      },
      {
        name: 'twilio',
        channel: 'sms',
        priority_order: 2,
        cost_paisa_default: 24,
        rate_limit_per_sec: 300,
      },
      {
        name: 'nodemailer_ethereal',
        channel: 'email',
        priority_order: 1,
        cost_paisa_default: 2,
        rate_limit_per_sec: 1000,
      },
      {
        name: 'fcm',
        channel: 'push',
        priority_order: 1,
        cost_paisa_default: 0,
        rate_limit_per_sec: 2000,
      },
      {
        name: 'whatsapp_cloud',
        channel: 'whatsapp',
        priority_order: 1,
        cost_paisa_default: 45,
        rate_limit_per_sec: 80,
      },
      {
        name: 'socketio_inapp',
        channel: 'in_app',
        priority_order: 1,
        cost_paisa_default: 0,
        rate_limit_per_sec: 5000,
      },
    ])
    .onConflict('name')
    .ignore();
}

if (require.main === module) {
  runSeed()
    .then(async () => {
      await closeDb();
      process.exit(0);
    })
    .catch(async (err) => {
      logger.error({ err }, 'Seed script failed');
      await closeDb();
      process.exit(1);
    });
}
