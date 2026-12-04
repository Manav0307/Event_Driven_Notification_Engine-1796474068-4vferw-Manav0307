import knex, { Knex } from 'knex';
import { getEnv } from '../config/env';

let dbInstance: Knex | null = null;

export function getKnexConfig(): Knex.Config {
  const env = getEnv();
  return {
    client: 'pg',
    connection: {
      host: env.DB_HOST,
      port: env.DB_PORT,
      database: env.DB_NAME,
      user: env.DB_USER,
      password: env.DB_PASSWORD,
      ssl: env.DB_SSL ? { rejectUnauthorized: false } : false,
    },
    pool: {
      min: env.DB_POOL_MIN,
      max: env.DB_POOL_MAX,
    },
    migrations: {
      directory: `${__dirname}/migrations`,
      extension: 'ts',
    },
  };
}

export function getDb(): Knex {
  if (!dbInstance) {
    dbInstance = knex(getKnexConfig());
  }
  return dbInstance;
}

export async function closeDb(): Promise<void> {
  if (dbInstance) {
    await dbInstance.destroy();
    dbInstance = null;
  }
}
