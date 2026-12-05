import path from 'path';
import {
  parseEventsFromCsv,
  streamCsvRows,
} from '../../src/simulation/datasetLoader';
import { runMarketCrashPartitionSimulation } from '../../src/simulation/challenges/marketCrashDrill';

describe('Part B Phase 1: Simulation Sample Datasets & Market Crash Isolation', () => {
  const samplesDir = path.resolve(process.cwd(), 'data/simulation/samples');

  it('verifies committed notification_events.csv sample matches 40/20/15/15/10% category distribution', async () => {
    const eventsPath = path.join(samplesDir, 'notification_events.csv');
    const events = await parseEventsFromCsv(eventsPath, 500);
    expect(events).toHaveLength(500);

    const counts: Record<string, number> = { TXNX: 0, RISK: 0, SIPX: 0, MKTX: 0, REGX: 0 };
    for (const e of events) {
      const cat = e.event_type.split('-')[0]!;
      counts[cat] = (counts[cat] ?? 0) + 1;
    }
    expect(counts.TXNX).toBe(200); // 40%
    expect(counts.RISK).toBe(100); // 20%
    expect(counts.SIPX).toBe(75); // 15%
    expect(counts.MKTX).toBe(75); // 15%
    expect(counts.REGX).toBe(50); // 10%
  });

  it('verifies committed user_profiles.csv sample matches 30% DND and 20/42/18/12/8% language distribution', async () => {
    const usersPath = path.join(samplesDir, 'user_profiles.csv');
    let total = 0;
    let dndCount = 0;
    const langs: Record<string, number> = { en: 0, hi: 0, mr: 0, ta: 0, te: 0 };

    await streamCsvRows(usersPath, (cols) => {
      total++;
      const lang = cols[4]!;
      const dnd = cols[6]!;
      langs[lang] = (langs[lang] ?? 0) + 1;
      if (dnd === 'registered') dndCount++;
    });

    expect(total).toBe(200);
    expect(dndCount).toBe(60); // 30%
    expect(langs.en).toBe(40); // 20%
    expect(langs.hi).toBe(84); // 42%
    expect(langs.mr).toBe(36); // 18%
    expect(langs.ta).toBe(24); // 12%
    expect(langs.te).toBe(16); // 8%
  });

  it('verifies committed delivery_failures.csv and user_complaints.csv sample distributions', async () => {
    const failuresPath = path.join(samplesDir, 'delivery_failures.csv');
    const failureCounts: Record<string, number> = {};
    const failureTotal = await streamCsvRows(failuresPath, (cols) => {
      const code = cols[3]!;
      failureCounts[code] = (failureCounts[code] ?? 0) + 1;
    });
    expect(failureTotal).toBe(200);
    expect(failureCounts.invalid_recipient).toBe(70); // 35%
    expect(failureCounts.provider_timeout).toBe(40); // 20%

    const complaintsPath = path.join(samplesDir, 'user_complaints.csv');
    const complaintCounts: Record<string, number> = {};
    const complaintTotal = await streamCsvRows(complaintsPath, (cols) => {
      const type = cols[2]!;
      complaintCounts[type] = (complaintCounts[type] ?? 0) + 1;
    });
    expect(complaintTotal).toBe(200);
    expect(complaintCounts.too_many_notifications).toBe(70); // 35%
    expect(complaintCounts.wrong_time).toBe(50); // 25%
  });

  it('runs Market Crash Challenge 1 burst with zero priority inversion and zero non-critical quiet bypasses', () => {
    const { criticalQueue, standardQueue, summary } = runMarketCrashPartitionSimulation(0.01);
    expect(summary.critical_margin_calls).toBe(280);
    expect(summary.critical_square_offs).toBe(32);
    expect(summary.price_alerts).toBe(4500);
    expect(summary.priority_inversions).toBe(0);
    expect(summary.non_critical_dnd_violations).toBe(0);
    expect(criticalQueue.every((i) => i.topic === 'notification-critical')).toBe(true);
    expect(standardQueue.every((i) => i.topic === 'notification-events')).toBe(true);
  });
});
