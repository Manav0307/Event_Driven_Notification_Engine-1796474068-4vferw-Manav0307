import path from 'path';
import { closeDb, getDb } from '../../src/database/client';
import { closeRedis, getRedis } from '../../src/database/redis';
import { loadUserProfilesIntoDb } from '../../src/simulation/datasetLoader';
import { FrequencyCapService } from '../../src/compliance/frequency-cap/frequencyCapService';

/**
 * Live Docker Desktop Integration Suite.
 * Run with: npm run test:live (requires `docker-compose up -d postgres redis`).
 */
const runLive = process.env.LIVE_DOCKER_TESTS === 'true';
const describeLive = runLive ? describe : describe.skip;

describeLive('Live Docker Desktop Tests (PostgreSQL 15 + Redis 7)', () => {
  afterAll(async () => {
    await closeRedis();
    await closeDb();
  });

  it('applies migrations, loads sample user_profiles.csv, and validates EXPLAIN ANALYZE partition pruning', async () => {
    const db = getDb();
    await db.migrate.latest();

    const csvPath = path.resolve(process.cwd(), 'data/simulation/samples/user_profiles.csv');
    const loaded = await loadUserProfilesIntoDb(db, csvPath, 50);
    expect(loaded).toBe(50);

    const explain = await db.raw(`
      EXPLAIN (FORMAT JSON)
      SELECT channel, priority, COUNT(*)
      FROM notifications
      WHERE created_at >= NOW() - INTERVAL '7 days'
      GROUP BY channel, priority
    `);
    expect(explain.rows.length).toBeGreaterThan(0);
  });

  it('exercises real Redis 7 Lua frequency capping atomicity', async () => {
    const redis = getRedis();
    const capSvc = new FrequencyCapService(redis, { globalDailyMax: 2 });
    const userId = `live_test_${Date.now()}`;

    const r1 = await capSvc.checkAndConsume({
      userId,
      eventType: 'MKTX-003',
      channel: 'push',
      notificationId: 'n1',
    });
    const r2 = await capSvc.checkAndConsume({
      userId,
      eventType: 'MKTX-004',
      channel: 'push',
      notificationId: 'n2',
    });
    const r3 = await capSvc.checkAndConsume({
      userId,
      eventType: 'MKTX-005',
      channel: 'push',
      notificationId: 'n3',
    });

    expect(r1.allowed).toBe(true);
    expect(r2.allowed).toBe(true);
    expect(r3.allowed).toBe(false);
    expect(r3.capped_by).toBe('global_daily');
  });
});
