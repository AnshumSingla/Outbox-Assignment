import { Redis } from 'ioredis';
import { env } from '../config/env';
import { logger } from './logger';

/** BullMQ requires `maxRetriesPerRequest: null` on connections it blocks on. */
export function createRedis(name = 'app'): Redis {
  const client = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null, enableReadyCheck: true });
  client.on('error', (err) => logger.error({ err: err.message, conn: name }, 'redis error'));
  return client;
}

/** General purpose client: counters, throttles, sessions, de-dupe keys. */
export const redis = createRedis('shared');
