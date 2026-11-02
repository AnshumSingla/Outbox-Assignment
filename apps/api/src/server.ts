import fs from 'node:fs';
import { createApp } from './app';
import { env } from './config/env';
import { logger } from './lib/logger';
import { prisma } from './lib/prisma';
import { redis } from './lib/redis';
import { closeQueues } from './queues';
import { ensureIndex } from './modules/search/search.service';
import { uploadsDir } from './modules/campaigns/campaigns.routes';

async function main() {
  fs.mkdirSync(uploadsDir, { recursive: true });
  await ensureIndex().catch((err) => logger.warn({ err: err.message }, 'elasticsearch unavailable, search falls back to the database'));

  const app = createApp();
  const server = app.listen(env.API_PORT, () => logger.info(`api listening on http://localhost:${env.API_PORT}  (queue board: /admin/queues)`));

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'api shutting down');
    server.close();
    await closeQueues();
    await redis.quit().catch(() => undefined);
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.error({ err }, 'api failed to start');
  process.exit(1);
});
