import Redis from 'ioredis';
import { getEnv } from '../config/env';
import { logger } from '../utils/logger';

let redisClient: Redis | null = null;

export function getRedis(): Redis {
  if (!redisClient) {
    const env = getEnv();
    redisClient = new Redis({
      host: env.REDIS_HOST,
      port: env.REDIS_PORT,
      password: env.REDIS_PASSWORD || undefined,
      maxRetriesPerRequest: 2,
      enableOfflineQueue: false,
      retryStrategy(times) {
        return Math.min(times * 100, 2000);
      },
    });
    redisClient.on('error', (err) => {
      logger.warn({ err: err.message }, 'Redis client connection error');
    });
  }
  return redisClient;
}

export async function closeRedis(): Promise<void> {
  if (redisClient) {
    await redisClient.quit();
    redisClient = null;
  }
}
