import { Queue, type JobsOptions } from 'bullmq';
import { createRedis } from '../lib/redis';

export const EMAIL_QUEUE = 'email-send';
export const INDEX_QUEUE = 'search-index';

export interface SendJobData {
  emailId: string;
}
export interface IndexJobData {
  emailId: string;
}

/** Queue producers share one connection; workers create their own (blocking connections). */
const producerConnection = createRedis('queue-producer');

export const emailQueue = new Queue<SendJobData>(EMAIL_QUEUE, {
  connection: producerConnection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 30_000 },
    removeOnComplete: { count: 2000 },
    removeOnFail: { count: 5000 },
  },
});

export const indexQueue = new Queue<IndexJobData>(INDEX_QUEUE, {
  connection: producerConnection,
  defaultJobOptions: {
    attempts: 5,
    backoff: { type: 'exponential', delay: 5_000 },
    removeOnComplete: true,
    removeOnFail: { count: 500 },
  },
});

/**
 * The job id IS the email id. BullMQ ignores an `add` whose id already exists, which makes
 * enqueueing idempotent: the API, the reconciler, or a retried request can all call this safely.
 */
export function sendJobFor(emailId: string, scheduledAt: Date, now = Date.now()): { name: string; data: SendJobData; opts: JobsOptions } {
  return {
    name: 'send',
    data: { emailId },
    opts: { jobId: emailId, delay: Math.max(0, scheduledAt.getTime() - now) },
  };
}

const chunk = <T>(arr: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};

export async function enqueueSends(rows: { id: string; scheduledAt: Date }[]): Promise<void> {
  const now = Date.now();
  for (const part of chunk(rows, 500)) {
    await emailQueue.addBulk(part.map((r) => sendJobFor(r.id, r.scheduledAt, now)));
  }
}

export async function enqueueIndex(emailIds: string[]): Promise<void> {
  for (const part of chunk(emailIds, 500)) {
    await indexQueue.addBulk(part.map((emailId) => ({ name: 'index', data: { emailId } })));
  }
}

export async function closeQueues(): Promise<void> {
  await Promise.all([emailQueue.close(), indexQueue.close()]);
  await producerConnection.quit().catch(() => undefined);
}
