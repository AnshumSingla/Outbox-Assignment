import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { redis } from '../lib/redis';
import { closeQueues } from '../queues';
import { createCampaign } from '../modules/campaigns/campaigns.service';

/**
 * Demo helper: schedules two overlapping batches from ONE sender, starting now, so their combined size
 * exceeds the sender's hourly limit. The first emails go out; the overflow is moved to the next hour
 * and, if the user connected Slack, a real alert is posted.
 *
 *   npm run demo:ratelimit -- you@example.com [emailsPerBatch]
 *
 * emailsPerBatch defaults to MAX_EMAILS_PER_HOUR_PER_SENDER, so two batches always overflow.
 */
async function main() {
  const [email, countArg] = process.argv.slice(2);
  if (!email) throw new Error('Usage: npm run demo:ratelimit -- <user email> [emailsPerBatch]');

  const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() }, include: { slack: true } });
  if (!user) throw new Error(`No user with email ${email}. Log in once in the app first.`);
  const sender = await prisma.sender.findFirst({ orderBy: { name: 'asc' } });
  if (!sender) throw new Error('No senders. Run: npm run db:seed');

  const perBatch = Number(countArg) || env.MAX_EMAILS_PER_HOUR_PER_SENDER;
  const run = Date.now().toString(36);

  for (const label of ['A', 'B']) {
    const result = await createCampaign(
      user.id,
      {
        senderId: sender.id,
        subject: `Rate limit demo, batch ${label}`,
        bodyHtml: `<p>Batch ${label} of the rate limit demo.</p>`,
        recipients: Array.from({ length: perBatch }, (_, i) => `${label.toLowerCase()}${i + 1}.${run}@ratelimit.demo`),
        delaySeconds: env.MIN_SEND_INTERVAL_MS / 1000,
        hourlyLimit: perBatch,
      },
      [],
    );
    console.log(`Batch ${label}: scheduled ${result.count} emails from ${sender.email}`);
  }

  console.log(
    `\nSender limit is ${env.MAX_EMAILS_PER_HOUR_PER_SENDER}/hour and ${perBatch * 2} emails were just scheduled for it.\n` +
      `Make sure the worker is running. Expect ${Math.min(perBatch * 2, env.MAX_EMAILS_PER_HOUR_PER_SENDER)} sent now and the rest moved to the next hour.\n` +
      (user.slack ? `Slack alert goes to ${user.slack.channel}.` : 'Slack is NOT connected for this user, so no alert will be posted.'),
  );
}

main()
  .catch((err) => {
    console.error(err.message ?? err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeQueues();
    await redis.quit().catch(() => undefined);
    await prisma.$disconnect();
  });
