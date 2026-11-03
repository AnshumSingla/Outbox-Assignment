// Tuned before the app config is imported: no throttle (so parallel jobs reach the DB claim) and a
// tiny hourly ceiling (so the limit path is easy to hit).
process.env.MIN_SEND_INTERVAL_MS = '0';
process.env.MAX_EMAILS_PER_HOUR_PER_SENDER = '2';

import { randomUUID } from 'node:crypto';
import { DelayedError, type Job } from 'bullmq';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextHourStart } from '@reachinbox/shared';

const { sendMail, notifyRateLimit, previewUrlOf } = vi.hoisted(() => ({ sendMail: vi.fn(), notifyRateLimit: vi.fn(), previewUrlOf: vi.fn() }));
vi.mock('../lib/mailer', () => ({ transportFor: () => ({ sendMail }), previewUrlOf }));
vi.mock('../queues', () => ({ enqueueIndex: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../modules/slack/notifier', () => ({ notifyRateLimit }));

const { prisma } = await import('../lib/prisma');
const { redis } = await import('../lib/redis');
const { processSendEmail } = await import('./sendEmail.processor');
type SendJobData = import('../queues').SendJobData;

const reachable = await Promise.all([prisma.$queryRaw`select 1`, redis.ping()]).then(() => true, () => false);

async function seed(emailCount: number, hourlyLimit = 100) {
  const tag = randomUUID();
  const user = await prisma.user.create({ data: { email: `${tag}@test.local`, name: 'Test' } });
  const sender = await prisma.sender.create({
    data: { name: 'S', email: `${tag}@sender.test`, smtpHost: 'localhost', smtpPort: 1025, smtpUser: 'u', smtpPass: 'p' },
  });
  const campaign = await prisma.campaign.create({
    data: { userId: user.id, senderId: sender.id, subject: 'Subject', bodyHtml: '<p>Hi</p>', bodyText: 'Hi', startAt: new Date(), delayMs: 0, hourlyLimit },
  });
  const emails = [];
  for (let i = 0; i < emailCount; i++) {
    emails.push(
      await prisma.email.create({
        data: { campaignId: campaign.id, userId: user.id, senderId: sender.id, toEmail: `r${i}@test.local`, scheduledAt: new Date() },
      }),
    );
  }
  return { user, sender, campaign, emails };
}

const fakeJob = (emailId: string, attemptsMade = 0) =>
  ({ data: { emailId }, attemptsMade, opts: { attempts: 3 }, moveToDelayed: vi.fn().mockResolvedValue(undefined) }) as unknown as Job<SendJobData> & {
    moveToDelayed: ReturnType<typeof vi.fn>;
  };

const cleanup: string[] = [];
const track = <T extends { user: { id: string }; sender: { id: string } }>(s: T) => (cleanup.push(s.user.id, s.sender.id), s);

beforeEach(() => {
  sendMail.mockReset().mockResolvedValue({ messageId: '<test@id>' });
  notifyRateLimit.mockReset();
  previewUrlOf.mockReset().mockReturnValue('https://ethereal.email/message/test');
});

afterAll(async () => {
  const users = cleanup.filter((_, i) => i % 2 === 0);
  const senders = cleanup.filter((_, i) => i % 2 === 1);
  if (reachable) {
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.sender.deleteMany({ where: { id: { in: senders } } });
  }
  await prisma.$disconnect();
  await redis.quit();
});

describe.skipIf(!reachable)('processSendEmail (Postgres + Redis, SMTP mocked)', () => {
  it('sends an email exactly once even when two workers process the same job at the same time', async () => {
    const { emails } = track(await seed(1));
    const id = emails[0]!.id;

    const results = await Promise.all([processSendEmail(fakeJob(id)), processSendEmail(fakeJob(id))]);

    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(results.filter((r) => 'sent' in r)).toHaveLength(1);
    expect(results.filter((r) => 'skipped' in r)).toHaveLength(1);
    const row = await prisma.email.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ status: 'SENT', attempts: 1, messageId: '<test@id>' });
    expect(row.sentAt).toBeInstanceOf(Date);
  });

  it('does not send again when the job is redelivered after it already succeeded', async () => {
    const { emails } = track(await seed(1));
    const id = emails[0]!.id;
    await processSendEmail(fakeJob(id));
    const again = await processSendEmail(fakeJob(id));
    expect(again).toEqual({ skipped: 'status is SENT' });
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it('never sends a cancelled email', async () => {
    const { emails } = track(await seed(1));
    await prisma.email.update({ where: { id: emails[0]!.id }, data: { status: 'CANCELLED' } });
    expect(await processSendEmail(fakeJob(emails[0]!.id))).toEqual({ skipped: 'status is CANCELLED' });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('defers (not drops, not fails) emails over the hourly limit and alerts Slack', async () => {
    const { emails, user, sender } = track(await seed(3)); // sender ceiling is 2/hour
    for (const e of emails.slice(0, 2)) await processSendEmail(fakeJob(e.id));
    expect(sendMail).toHaveBeenCalledTimes(2);

    const third = fakeJob(emails[2]!.id);
    await expect(processSendEmail(third)).rejects.toBeInstanceOf(DelayedError);

    expect(sendMail).toHaveBeenCalledTimes(2); // the third was NOT sent
    const nextHour = nextHourStart(new Date()).getTime();
    expect(third.moveToDelayed).toHaveBeenCalledTimes(1);
    expect(third.moveToDelayed.mock.calls[0]![0]).toBeGreaterThanOrEqual(nextHour);

    const row = await prisma.email.findUniqueOrThrow({ where: { id: emails[2]!.id } });
    expect(row.status).toBe('SCHEDULED'); // still alive
    expect(row.deferrals).toBe(1);
    expect(row.scheduledAt.getTime()).toBeGreaterThanOrEqual(nextHour);

    expect(notifyRateLimit).toHaveBeenCalledWith(expect.objectContaining({ userId: user.id, senderId: sender.id, scope: 'sender', limit: 2 }));
  });

  it('never sends before the persisted scheduledAt, even if the job runs early (promoted or re-added job)', async () => {
    const { emails } = track(await seed(1));
    const id = emails[0]!.id;
    const inOneHour = new Date(Date.now() + 3_600_000);
    await prisma.email.update({ where: { id }, data: { scheduledAt: inOneHour } });

    const job = fakeJob(id);
    await expect(processSendEmail(job)).rejects.toBeInstanceOf(DelayedError);

    expect(sendMail).not.toHaveBeenCalled();
    expect(job.moveToDelayed).toHaveBeenCalledWith(inOneHour.getTime(), undefined);
    expect((await prisma.email.findUniqueOrThrow({ where: { id } })).status).toBe('SCHEDULED'); // still alive, will fire on time
  });

  it('does not reset a delivered email to SCHEDULED when recording the result fails (that would trigger a duplicate send)', async () => {
    const { emails } = track(await seed(1));
    const id = emails[0]!.id;
    // Recording the result runs right after SMTP accepted the message; make that step blow up.
    previewUrlOf.mockImplementationOnce(() => {
      throw new Error('recording the result failed');
    });

    const outcome = await processSendEmail(fakeJob(id)); // must resolve: BullMQ must not retry a delivered message

    expect(outcome).toMatchObject({ sent: true });
    expect(sendMail).toHaveBeenCalledTimes(1);
    const row = await prisma.email.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe('SENDING'); // never back to SCHEDULED; boot/stall reconciliation resolves it without re-sending
  });

  it('does not overwrite CANCELLED when a send that was already in flight finishes', async () => {
    const { emails } = track(await seed(1));
    const id = emails[0]!.id;
    sendMail.mockImplementationOnce(async () => {
      await prisma.email.update({ where: { id }, data: { status: 'CANCELLED' } }); // owner cancels mid-send
      return { messageId: '<late@id>' };
    });
    await processSendEmail(fakeJob(id));
    expect((await prisma.email.findUniqueOrThrow({ where: { id } })).status).toBe('CANCELLED');
  });

  it('keeps the email SCHEDULED for a retry after a transient SMTP failure, and marks FAILED on the last attempt', async () => {
    const { emails } = track(await seed(2));
    sendMail.mockRejectedValue(new Error('SMTP connection reset'));

    await expect(processSendEmail(fakeJob(emails[0]!.id, 0))).rejects.toThrow('SMTP connection reset');
    expect(await prisma.email.findUniqueOrThrow({ where: { id: emails[0]!.id } })).toMatchObject({ status: 'SCHEDULED', lastError: 'SMTP connection reset' });

    await expect(processSendEmail(fakeJob(emails[1]!.id, 2))).rejects.toThrow();
    const failed = await prisma.email.findUniqueOrThrow({ where: { id: emails[1]!.id } });
    expect(failed.status).toBe('FAILED');
    expect(failed.sentAt).toBeInstanceOf(Date);
  });
});
