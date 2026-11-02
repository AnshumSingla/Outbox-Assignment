import { prisma } from '../lib/prisma';
import { logger } from '../lib/logger';
import { enqueueSends } from '../queues';

/** A row stuck in SENDING longer than this was interrupted mid-send (process killed). */
export const STALE_SENDING_MS = 2 * 60_000;

/**
 * Runs once when a worker boots. Not a timer, so it is not a cron job.
 *
 * 1. Rows left in SENDING by a crash: we cannot know whether SMTP accepted the message, so we choose
 *    at-most-once and mark them FAILED rather than risk a duplicate send.
 * 2. Rows that are SCHEDULED but have no BullMQ job (API died between the DB commit and the enqueue,
 *    or Redis lost data): re-add them. `add` with an existing jobId is a no-op, so this is safe to run
 *    from any number of workers at once.
 */
export async function reconcile(): Promise<{ interrupted: number; requeued: number }> {
  const stale = await prisma.email.updateMany({
    where: { status: 'SENDING', updatedAt: { lt: new Date(Date.now() - STALE_SENDING_MS) } },
    data: {
      status: 'FAILED',
      lastError: 'Interrupted while sending. Delivery unknown, not retried to avoid a duplicate.',
      sentAt: new Date(),
    },
  });

  let requeued = 0;
  let cursor: string | undefined;
  for (;;) {
    const rows = await prisma.email.findMany({
      where: { status: 'SCHEDULED' },
      select: { id: true, scheduledAt: true },
      orderBy: { id: 'asc' },
      take: 1000,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (rows.length === 0) break;
    await enqueueSends(rows);
    requeued += rows.length;
    cursor = rows[rows.length - 1]!.id;
  }

  logger.info({ interrupted: stale.count, checked: requeued }, 'reconciliation finished');
  return { interrupted: stale.count, requeued };
}
