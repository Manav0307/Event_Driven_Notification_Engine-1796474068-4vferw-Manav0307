import fs from 'fs';
import readline from 'readline';
import type { Knex } from 'knex';
import { v4 as uuidv4 } from 'uuid';
import type { EventCode } from '../events/taxonomy';
import { validateIngestEvent } from '../events/validators/event.validator';
import { encryptPii, hashPiiForLookup } from '../utils/crypto';

export interface ParsedUserProfileRow {
  user_id: string;
  name: string;
  phone: string;
  email: string;
  language: string;
  timezone: string;
  dnd_status: string;
  dnd_categories: string;
  account_type: string;
  risk_profile: string;
  quiet_hours_start: string;
  quiet_hours_end: string;
}

export interface ParsedNotificationEventRow {
  event_id: string;
  event_type: EventCode;
  user_id: string;
  timestamp: string;
  priority: number;
  source_system: string;
  payload: Record<string, unknown>;
  channel_preference: string;
}

/**
 * Simple RFC-4180 compliant single-line CSV parser supporting quoted JSON fields.
 */
export function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

export async function streamCsvRows(
  filePath: string,
  onRow: (cols: string[], rowIndex: number) => Promise<void> | void,
  limit?: number,
): Promise<number> {
  const rl = readline.createInterface({
    input: fs.createReadStream(filePath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  let index = 0;
  let processed = 0;
  for await (const line of rl) {
    if (!line.trim()) continue;
    if (index === 0) {
      index++;
      continue; // skip header
    }
    if (limit !== undefined && processed >= limit) {
      break;
    }
    await onRow(parseCsvLine(line), processed);
    processed++;
    index++;
  }
  return processed;
}

export async function loadUserProfilesIntoDb(
  db: Knex,
  csvPath: string,
  limit?: number,
): Promise<number> {
  const batchUsers: Array<Record<string, unknown>> = [];
  const batchDnd: Array<Record<string, unknown>> = [];

  const flush = async (): Promise<void> => {
    if (batchUsers.length === 0) return;
    await db('users').insert(batchUsers.splice(0)).onConflict('external_user_id').ignore();
    if (batchDnd.length > 0) {
      await db('dnd_registry').insert(batchDnd.splice(0)).onConflict('phone_hash').ignore();
    }
  };

  const loaded = await streamCsvRows(
    csvPath,
    async (cols) => {
      const [
        userId,
        name,
        phone,
        email,
        language,
        timezone,
        dndStatus,
        dndCategories,
        accountType,
        ,
        ,
        quietStart,
        quietEnd,
      ] = cols;
      if (!userId || !phone || !email) return;

      const phoneHash = hashPiiForLookup(phone);
      const segment = accountType === 'HNI' || accountType === 'premium' ? 'premium' : 'retail';

      batchUsers.push({
        id: uuidv4(),
        external_user_id: userId,
        phone_encrypted: encryptPii(phone),
        phone_hash: phoneHash,
        email_encrypted: encryptPii(email),
        email_hash: hashPiiForLookup(email),
        full_name: name || 'Zetheta User',
        preferred_language: language || 'en',
        timezone: timezone || 'Asia/Kolkata',
        segment,
        quiet_hours_start: quietStart || '21:00',
        quiet_hours_end: quietEnd || '08:00',
      });

      if (dndStatus === 'registered') {
        const cats = (dndCategories ?? '').split(',').map((c) => c.trim());
        batchDnd.push({
          phone_hash: phoneHash,
          is_dnd_registered: true,
          category_1_opted_in: cats.includes('1'),
          source: 'SIM_DATASET',
        });
      }

      if (batchUsers.length >= 250) {
        await flush();
      }
    },
    limit,
  );

  await flush();
  return loaded;
}

export async function parseEventsFromCsv(
  csvPath: string,
  limit = 1000,
): Promise<ParsedNotificationEventRow[]> {
  const rows: ParsedNotificationEventRow[] = [];
  await streamCsvRows(
    csvPath,
    (cols) => {
      const [
        eventId,
        eventType,
        userId,
        timestamp,
        priorityStr,
        sourceSystem,
        payloadJson,
        channelPref,
      ] = cols;
      if (!eventId || !eventType || !userId || !timestamp || !payloadJson) return;
      const payload = JSON.parse(payloadJson) as Record<string, unknown>;
      validateIngestEvent(
        {
          event_type: eventType as EventCode,
          event_id: eventId,
          source_system: sourceSystem || 'simulation_csv',
          timestamp,
          priority: Number(priorityStr || 3),
          user_id: userId,
          payload,
        },
        { allowHistoricalDeadlines: true },
      );
      rows.push({
        event_id: eventId,
        event_type: eventType as EventCode,
        user_id: userId,
        timestamp,
        priority: Number(priorityStr || 3),
        source_system: sourceSystem || 'simulation_csv',
        payload,
        channel_preference: channelPref || 'push',
      });
    },
    limit,
  );
  return rows;
}
