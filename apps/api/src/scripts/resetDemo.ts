import { prisma } from '../lib/prisma';
import { redis } from '../lib/redis';
import { es, EMAILS_INDEX } from '../lib/elastic';
import { closeQueues, emailQueue, indexQueue } from '../queues';
import { ensureIndex } from '../modules/search/search.service';

/**
 * Wipes scheduling data so a demo starts from a clean slate: all BullMQ jobs, emails, campaigns,
 * rate-limit counters and the search index. Senders are kept (they cost an Ethereal signup each).
 * Pass --users to also delete accounts and their Slack connections.
 */
async function main() {
  const withUsers = process.argv.includes('--users');

  await emailQueue.obliterate({ force: true });
  await indexQueue.obliterate({ force: true });

  const emails = await prisma.email.deleteMany();
  const campaigns = await prisma.campaign.deleteMany();
  const users = withUsers ? await prisma.user.deleteMany() : { count: 0 };

  let deletedKeys = 0;
  for (const pattern of ['rl:*', 'throttle:*', 'slack:notified:*']) {
    let cursor = '0';
    do {
      const [next, batch] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 500);
      cursor = next;
      if (batch.length) deletedKeys += await redis.del(...batch);
    } while (cursor !== '0');
  }

  await es.indices.delete({ index: EMAILS_INDEX }, { ignore: [404] });
  await ensureIndex().catch(() => undefined);

  console.log(`Removed ${emails.count} emails, ${campaigns.count} campaigns, ${users.count} users, ${deletedKeys} Redis counters, all queued jobs and the search index.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeQueues();
    await redis.quit().catch(() => undefined);
    await prisma.$disconnect();
  });
