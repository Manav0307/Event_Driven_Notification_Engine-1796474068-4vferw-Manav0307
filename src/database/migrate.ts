import { closeDb, getDb } from './client';
import { logger } from '../utils/logger';

async function run(): Promise<void> {
  const command = process.argv[2] ?? 'latest';
  const db = getDb();
  try {
    if (command === 'rollback') {
      await db.migrate.rollback();
      logger.info('Database rollback completed');
    } else {
      const [batch, log] = await db.migrate.latest();
      logger.info({ batch, migrations: log }, 'Database migrations applied');
    }
  } finally {
    await closeDb();
  }
}

run().catch((err) => {
  logger.error({ err }, 'Migration command failed');
  process.exit(1);
});
