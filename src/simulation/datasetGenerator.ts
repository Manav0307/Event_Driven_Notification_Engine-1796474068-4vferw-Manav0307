import fs from 'fs';
import path from 'path';
import { buildSamplePayload } from '../events/factory';
import type { EventCode } from '../events/taxonomy';

export interface DatasetGenerationCounts {
  events: number;
  users: number;
  failures: number;
  complaints: number;
  legacyDndViolations: number;
}

export const SAMPLE_COUNTS: DatasetGenerationCounts = {
  events: 500,
  users: 200,
  failures: 200,
  complaints: 200,
  legacyDndViolations: 200,
};

export const FULL_COUNTS: DatasetGenerationCounts = {
  events: 100_000,
  users: 10_000,
  failures: 5_000,
  complaints: 2_000,
  legacyDndViolations: 12_847,
};

export const CRISIS_COUNTS: DatasetGenerationCounts = {
  events: 500_000,
  users: 10_000,
  failures: 5_000,
  complaints: 15_000,
  legacyDndViolations: 12_847,
};

function createSeededRng(seed = 493556): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function csvEscape(value: string | number | boolean): string {
  const s = String(value);
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function writeLine(stream: fs.WriteStream, cols: Array<string | number | boolean>): Promise<void> {
  const line = `${cols.map(csvEscape).join(',')}\n`;
  if (!stream.write(line)) {
    return new Promise((resolve) => stream.once('drain', resolve));
  }
  return Promise.resolve();
}

function closeStream(stream: fs.WriteStream): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.on('error', reject);
    stream.end(() => resolve());
  });
}

const CATEGORY_EVENTS: Record<'TXNX' | 'RISK' | 'SIPX' | 'MKTX' | 'REGX', EventCode[]> = {
  TXNX: ['TXNX-001', 'TXNX-002', 'TXNX-003', 'TXNX-004', 'TXNX-005'],
  RISK: ['RISK-001', 'RISK-002', 'RISK-003', 'RISK-004', 'RISK-005'],
  SIPX: ['SIPX-001', 'SIPX-002', 'SIPX-003', 'SIPX-004', 'SIPX-005'],
  MKTX: ['MKTX-001', 'MKTX-002', 'MKTX-003', 'MKTX-004', 'MKTX-005'],
  REGX: ['REGX-001', 'REGX-002', 'REGX-003', 'REGX-004', 'REGX-005'],
};

const EVENT_PRIORITY: Record<EventCode, number> = {
  'TXNX-001': 2,
  'TXNX-002': 2,
  'TXNX-003': 2,
  'TXNX-004': 3,
  'TXNX-005': 2,
  'RISK-001': 1,
  'RISK-002': 1,
  'RISK-003': 1,
  'RISK-004': 2,
  'RISK-005': 3,
  'SIPX-001': 3,
  'SIPX-002': 2,
  'SIPX-003': 2,
  'SIPX-004': 5,
  'SIPX-005': 5,
  'MKTX-001': 2,
  'MKTX-002': 1,
  'MKTX-003': 5,
  'MKTX-004': 3,
  'MKTX-005': 3,
  'REGX-001': 2,
  'REGX-002': 3,
  'REGX-003': 2,
  'REGX-004': 3,
  'REGX-005': 5,
};

function pickByWeightedSlot<T>(index: number, buckets: Array<[number, T]>): T {
  const pct = index % 100;
  let acc = 0;
  for (const [weight, value] of buckets) {
    acc += weight;
    if (pct < acc) return value;
  }
  return buckets[buckets.length - 1]![1];
}

function buildIstTimestamp(index: number, rng: () => number): string {
  // 80% market hours (09:15-15:30 IST = 03:45-10:00 UTC), 10% pre-market, 10% post-market
  const bucket = index % 10;
  const dayOffset = Math.floor(rng() * 30);
  const baseUtc = new Date(Date.UTC(2026, 10, 4 + dayOffset, 0, 0, 0));

  let totalIstMinutes: number;
  if (bucket < 8) {
    // 09:15 (555) to 15:30 (930)
    totalIstMinutes = 555 + Math.floor(rng() * (930 - 555));
  } else if (bucket === 8) {
    // Pre-market: 07:30 (450) to 09:14 (554)
    totalIstMinutes = 450 + Math.floor(rng() * 104);
  } else {
    // Post-market: 15:31 (931) to 21:00 (1260)
    totalIstMinutes = 931 + Math.floor(rng() * 329);
  }

  // Convert IST (UTC+05:30 = 330m) to UTC
  const utcMs = baseUtc.getTime() + (totalIstMinutes - 330) * 60_000 + Math.floor(rng() * 60_000);
  return new Date(utcMs).toISOString();
}

export async function generateUserProfilesCsv(
  outDir: string,
  count: number,
  seed = 493556,
): Promise<string> {
  const filePath = path.join(outDir, 'user_profiles.csv');
  const stream = fs.createWriteStream(filePath, { encoding: 'utf8' });
  const rng = createSeededRng(seed);

  await writeLine(stream, [
    'user_id',
    'name',
    'phone',
    'email',
    'language',
    'timezone',
    'dnd_status',
    'dnd_categories',
    'account_type',
    'risk_profile',
    'notification_preferences',
    'quiet_hours_start',
    'quiet_hours_end',
    'created_at',
  ]);

  const accountTypes = ['basic', 'premium', 'HNI'] as const;
  const riskProfiles = ['conservative', 'moderate', 'aggressive'] as const;

  for (let i = 0; i < count; i++) {
    const idx = i + 1;
    const userId =
      idx === 1
        ? 'usr_a1b2c3d4-e5f6-7890-abcd-ef1234567890'
        : `usr_${String(idx).padStart(6, '0')}`;
    const lang = pickByWeightedSlot(i, [
      [20, 'en'],
      [42, 'hi'],
      [18, 'mr'],
      [12, 'ta'],
      [8, 'te'],
    ]);
    // 30% DND registered, 70% not registered
    const isDnd = i % 10 < 3;
    const dndStatus = isDnd ? 'registered' : 'not_registered';
    const dndCats = isDnd ? (i % 30 === 0 ? '1,3' : '2,4,5') : '';
    const accountType = accountTypes[i % accountTypes.length]!;
    const riskProfile = riskProfiles[Math.floor(rng() * riskProfiles.length)]!;
    const prefs = JSON.stringify({
      TXNX: { sms: true, email: true, push: true, whatsapp: accountType !== 'basic', in_app: true },
      MKTX: { sms: false, email: true, push: true, whatsapp: false, in_app: true },
    });

    await writeLine(stream, [
      userId,
      `Zetheta Investor ${idx}`,
      `+9198${String(10000000 + idx).padStart(8, '0')}`,
      `investor${idx}@zethetawealth.test`,
      lang,
      'Asia/Kolkata',
      dndStatus,
      dndCats,
      accountType,
      riskProfile,
      prefs,
      i % 5 === 0 ? '22:00' : '21:00',
      i % 5 === 0 ? '07:30' : '08:00',
      new Date(Date.UTC(2026, 0, 1 + (i % 300))).toISOString(),
    ]);
  }

  await closeStream(stream);
  return filePath;
}

export async function generateNotificationEventsCsv(
  outDir: string,
  count: number,
  userCount: number,
  seed = 493557,
): Promise<string> {
  const filePath = path.join(outDir, 'notification_events.csv');
  const stream = fs.createWriteStream(filePath, { encoding: 'utf8' });
  const rng = createSeededRng(seed);

  await writeLine(stream, [
    'event_id',
    'event_type',
    'user_id',
    'timestamp',
    'priority',
    'source_system',
    'payload',
    'channel_preference',
  ]);

  // Pre-build sample payload JSON strings once per event type for blazing fast 100K-500K generation
  const cachedPayloads = new Map<EventCode, string>();
  for (const codes of Object.values(CATEGORY_EVENTS)) {
    for (const code of codes) {
      cachedPayloads.set(code, JSON.stringify(buildSamplePayload(code)));
    }
  }

  const channels = ['push', 'sms', 'email', 'whatsapp', 'in_app'] as const;

  for (let i = 0; i < count; i++) {
    // 40% TXNX, 20% RISK, 15% SIPX, 15% MKTX, 10% REGX
    const cat = pickByWeightedSlot(i, [
      [40, 'TXNX' as const],
      [20, 'RISK' as const],
      [15, 'SIPX' as const],
      [15, 'MKTX' as const],
      [10, 'REGX' as const],
    ]);
    const codes = CATEGORY_EVENTS[cat];
    const eventType = codes[i % codes.length]!;
    const userIdx = (i % userCount) + 1;
    const userId =
      userIdx === 1
        ? 'usr_a1b2c3d4-e5f6-7890-abcd-ef1234567890'
        : `usr_${String(userIdx).padStart(6, '0')}`;

    await writeLine(stream, [
      `EVT-SIM-${String(i + 1).padStart(7, '0')}`,
      eventType,
      userId,
      buildIstTimestamp(i, rng),
      EVENT_PRIORITY[eventType],
      `${cat.toLowerCase()}_engine`,
      cachedPayloads.get(eventType)!,
      channels[i % channels.length]!,
    ]);
  }

  await closeStream(stream);
  return filePath;
}

export async function generateDeliveryFailuresCsv(
  outDir: string,
  count: number,
  seed = 493558,
): Promise<string> {
  const filePath = path.join(outDir, 'delivery_failures.csv');
  const stream = fs.createWriteStream(filePath, { encoding: 'utf8' });
  const rng = createSeededRng(seed);

  await writeLine(stream, [
    'notification_id',
    'channel',
    'provider',
    'failure_code',
    'failure_reason',
    'retry_count',
    'final_status',
    'timestamp',
  ]);

  const reasonMap: Record<
    string,
    { channel: string; provider: string; msg: string; status: string }
  > = {
    invalid_recipient: {
      channel: 'sms',
      provider: 'msg91',
      msg: 'Invalid phone format',
      status: 'DLQ',
    },
    provider_timeout: {
      channel: 'sms',
      provider: 'msg91',
      msg: 'Gateway read timeout',
      status: 'FAILED',
    },
    rate_limited: {
      channel: 'whatsapp',
      provider: 'whatsapp_cloud',
      msg: 'HTTP 429 tier cap',
      status: 'RETRYING',
    },
    network_error: {
      channel: 'email',
      provider: 'nodemailer_ethereal',
      msg: 'ECONNRESET SMTP',
      status: 'FAILED',
    },
    invalid_template: {
      channel: 'whatsapp',
      provider: 'whatsapp_cloud',
      msg: 'Template unapproved',
      status: 'DLQ',
    },
    dnd_blocked: { channel: 'sms', provider: 'msg91', msg: 'TRAI DND active', status: 'DND' },
    expired_token: {
      channel: 'push',
      provider: 'fcm',
      msg: 'Unregistered FCM token',
      status: 'DLQ',
    },
  };

  for (let i = 0; i < count; i++) {
    // 35% invalid_recipient, 20% provider_timeout, 15% rate_limited, 10% network_error, 8% invalid_template, 7% dnd_blocked, 5% expired_token
    const code = pickByWeightedSlot(i, [
      [35, 'invalid_recipient'],
      [20, 'provider_timeout'],
      [15, 'rate_limited'],
      [10, 'network_error'],
      [8, 'invalid_template'],
      [7, 'dnd_blocked'],
      [5, 'expired_token'],
    ]);
    const info = reasonMap[code]!;
    await writeLine(stream, [
      `ntf_fail_${String(i + 1).padStart(6, '0')}`,
      info.channel,
      info.provider,
      code,
      info.msg,
      Math.floor(rng() * 5) + 1,
      info.status,
      new Date(Date.now() - Math.floor(rng() * 30 * 86400_000)).toISOString(),
    ]);
  }

  await closeStream(stream);
  return filePath;
}

export async function generateUserComplaintsCsv(
  outDir: string,
  count: number,
  userCount: number,
  seed = 493559,
): Promise<string> {
  const filePath = path.join(outDir, 'user_complaints.csv');
  const stream = fs.createWriteStream(filePath, { encoding: 'utf8' });
  const rng = createSeededRng(seed);

  await writeLine(stream, [
    'complaint_id',
    'user_id',
    'complaint_type',
    'channel',
    'event_type',
    'description',
    'timestamp',
    'resolved',
  ]);

  const descMap: Record<string, { channel: string; eventType: string; text: string }> = {
    too_many_notifications: {
      channel: 'push',
      eventType: 'MKTX-001',
      text: 'Received 20+ price alerts in an hour',
    },
    wrong_time: {
      channel: 'sms',
      eventType: 'SIPX-004',
      text: 'Promotional SMS received at 23:45 IST',
    },
    irrelevant_content: {
      channel: 'email',
      eventType: 'MKTX-005',
      text: 'Received English alert instead of Hindi',
    },
    wrong_channel: {
      channel: 'sms',
      eventType: 'MKTX-004',
      text: 'Preferred push/in-app instead of SMS',
    },
    missing_critical_notification: {
      channel: 'sms',
      eventType: 'RISK-001',
      text: 'Margin call arrived after deadline',
    },
  };

  for (let i = 0; i < count; i++) {
    // 35% too_many, 25% wrong_time, 20% irrelevant_content, 12% wrong_channel, 8% missing_critical
    const type = pickByWeightedSlot(i, [
      [35, 'too_many_notifications'],
      [25, 'wrong_time'],
      [20, 'irrelevant_content'],
      [12, 'wrong_channel'],
      [8, 'missing_critical_notification'],
    ]);
    const info = descMap[type]!;
    const userIdx = (i % userCount) + 1;

    await writeLine(stream, [
      `CMP-${String(i + 1).padStart(6, '0')}`,
      `usr_${String(userIdx).padStart(6, '0')}`,
      type,
      info.channel,
      info.eventType,
      info.text,
      new Date(Date.now() - Math.floor(rng() * 30 * 86400_000)).toISOString(),
      i % 3 === 0 ? 'true' : 'false',
    ]);
  }

  await closeStream(stream);
  return filePath;
}

export async function generateLegacyBaselineDumps(
  outDir: string,
  dndViolationCount: number,
): Promise<{ dndViolationsPath: string; deliveryPerformancePath: string }> {
  const dndViolationsPath = path.join(outDir, 'dnd_violations_legacy.csv');
  const dndStream = fs.createWriteStream(dndViolationsPath, { encoding: 'utf8' });
  await writeLine(dndStream, [
    'violation_id',
    'user_id',
    'event_type',
    'root_cause',
    'penalty_risk_inr',
    'timestamp',
  ]);

  const causes = [
    'stale_dnd_db',
    'promotional_tagged_transactional',
    'missing_consent_record',
    'race_condition',
  ];
  for (let i = 0; i < dndViolationCount; i++) {
    await writeLine(dndStream, [
      `DNDV-${String(i + 1).padStart(5, '0')}`,
      `usr_${String((i % 10000) + 1).padStart(6, '0')}`,
      i % 2 === 0 ? 'SIPX-004' : 'MKTX-004',
      causes[i % causes.length]!,
      5000000,
      new Date(Date.UTC(2026, 8 + (i % 3), 1 + (i % 28))).toISOString(),
    ]);
  }
  await closeStream(dndStream);

  const deliveryPerformancePath = path.join(outDir, 'delivery_performance_legacy.csv');
  const perfStream = fs.createWriteStream(deliveryPerformancePath, { encoding: 'utf8' });
  await writeLine(perfStream, [
    'provider',
    'channel',
    'p50_ms',
    'p95_ms',
    'p99_ms',
    'failure_rate',
    'monthly_cost_inr',
  ]);
  await writeLine(perfStream, ['msg91_legacy', 'sms', 4500, 22000, 47000, 0.187, 1830000]);
  await writeLine(perfStream, ['smtp_legacy', 'email', 8000, 35000, 62000, 0.11, 140000]);
  await writeLine(perfStream, ['fcm_legacy', 'push', 2200, 14000, 29000, 0.24, 0]);
  await closeStream(perfStream);

  return { dndViolationsPath, deliveryPerformancePath };
}

export async function generateAllDatasets(options: {
  outDir: string;
  counts: DatasetGenerationCounts;
}): Promise<Record<string, string>> {
  fs.mkdirSync(options.outDir, { recursive: true });
  const usersPath = await generateUserProfilesCsv(options.outDir, options.counts.users);
  const eventsPath = await generateNotificationEventsCsv(
    options.outDir,
    options.counts.events,
    options.counts.users,
  );
  const failuresPath = await generateDeliveryFailuresCsv(options.outDir, options.counts.failures);
  const complaintsPath = await generateUserComplaintsCsv(
    options.outDir,
    options.counts.complaints,
    options.counts.users,
  );
  const legacy = await generateLegacyBaselineDumps(
    options.outDir,
    options.counts.legacyDndViolations,
  );

  return {
    usersPath,
    eventsPath,
    failuresPath,
    complaintsPath,
    ...legacy,
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const modeArg = args.find((a) => a.startsWith('--mode='))?.split('=')[1] ?? 'full';
  const counts =
    modeArg === 'sample' ? SAMPLE_COUNTS : modeArg === 'crisis' ? CRISIS_COUNTS : FULL_COUNTS;
  const subDir = modeArg === 'sample' ? 'samples' : 'full';
  const outDir = path.resolve(process.cwd(), 'data/simulation', subDir);

  generateAllDatasets({ outDir, counts })
    .then((paths) => {
      process.stdout.write(
        `Generated ${modeArg} datasets in ${outDir}: ${JSON.stringify(paths)}\n`,
      );
      process.exit(0);
    })
    .catch((err) => {
      process.stderr.write(
        `Dataset generation failed: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      process.exit(1);
    });
}
