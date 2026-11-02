import { Worker } from 'bullmq';
import { env } from './config/env';
import { logger } from './lib/logger';
import { prisma } from './lib/prisma';
import { redis, createRedis } from './lib/redis';
import { closeTransports } from './lib/mailer';
import { EMAIL_QUEUE, INDEX_QUEUE, closeQueues, type IndexJobData, type SendJobData } from './queues';
import { processSendEmail } from './worker/sendEmail.processor';
import { processIndexEmail } from './worker/indexEmail.processor';
import { markInterrupted, reconcile } from './scheduler/reconciler';
import { ensureIndex } from './modules/search/search.service';

async function main() {
  await ensureIndex().catch((err) => logger.warn({ err: err.message }, 'elasticsearch unavailable, search indexing will retry'));
  await reconcile();

  const sendWorker = new Worker<SendJobData>(EMAIL_QUEUE, processSendEmail, {
    connection: createRedis('worker-send'),
    concurrency: env.WORKER_CONCURRENCY,
  });
  const indexWorker = new Worker<IndexJobData>(INDEX_QUEUE, processIndexEmail, {
    connection: createRedis('worker-index'),
    concurrency: 5,
  });

  sendWorker.on('failed', (job, err) => {
    logger.warn({ jobId: job?.id, err: err.message }, 'send job failed');
    if (job?.id && /stalled/i.test(err.message)) void markInterrupted(job.id).catch(() => undefined);
  });
  // A worker that died mid-send leaves its job stalled; another worker detects it and fires this.
  sendWorker.on('stalled', (jobId) => void markInterrupted(jobId).catch((err) => logger.warn({ err: err.message }, 'could not mark interrupted send')));
  indexWorker.on('failed', (job, err) => logger.warn({ jobId: job?.id, err: err.message }, 'index job failed'));
  sendWorker.on('error', (err) => logger.error({ err: err.message }, 'send worker error'));

  logger.info(
    { concurrency: env.WORKER_CONCURRENCY, minIntervalMs: env.MIN_SEND_INTERVAL_MS, perSenderPerHour: env.MAX_EMAILS_PER_HOUR_PER_SENDER },
    'worker started',
  );

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    logger.info({ signal }, 'worker shutting down, waiting for active jobs');
    await Promise.all([sendWorker.close(), indexWorker.close()]); // waits for in-flight jobs
    closeTransports();
    await closeQueues();
    await redis.quit().catch(() => undefined);
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.error({ err }, 'worker failed to start');
  process.exit(1);
});
