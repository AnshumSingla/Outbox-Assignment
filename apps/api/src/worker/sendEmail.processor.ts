import { DelayedError, type Job } from 'bullmq';
import { hourWindowKey } from '@reachinbox/shared';
import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { redis } from '../lib/redis';
import { logger } from '../lib/logger';
import { previewUrlOf, transportFor } from '../lib/mailer';
import { enqueueIndex, type SendJobData } from '../queues';
import { acquireSendSlot, deferToNextWindow, releaseSendSlot } from '../scheduler/rateLimiter';
import { notifyRateLimit } from '../modules/slack/notifier';

export type SendOutcome = { sent: true; messageId: string } | { skipped: string };

/** A job may fire this much before `scheduledAt` (timer granularity) without being re-delayed. */
export const SCHEDULE_TOLERANCE_MS = 1000;

/**
 * Order of operations matters here, every step is a guard against a duplicate or a lost email:
 *
 *  1. status != SCHEDULED  -> nothing to do (already sent, cancelled, or a redelivered job)
 *  2. Redis gate           -> min delay between sends + hourly limits, atomic across all workers
 *  3. DB claim             -> UPDATE ... WHERE status='SCHEDULED'; only one worker can win
 *  4. SMTP send, then record the result
 */
export async function processSendEmail(job: Job<SendJobData>, token?: string): Promise<SendOutcome> {
  const { emailId } = job.data;

  const email = await loadEmail(emailId);
  if (!email) return { skipped: 'email row no longer exists' };
  if (email.status !== 'SCHEDULED') return { skipped: `status is ${email.status}` };

  // The database row is the source of truth for WHEN to send, not the queue. Anything that makes a delayed
  // job runnable early (a promoted or re-added job, clock skew, a restored Redis snapshot) must not send
  // the email ahead of its schedule: put the job back to sleep until the persisted time.
  if (email.scheduledAt.getTime() - Date.now() > SCHEDULE_TOLERANCE_MS) {
    await job.moveToDelayed(email.scheduledAt.getTime(), token);
    logger.warn({ emailId, scheduledAt: email.scheduledAt }, 'job ran before its scheduled time, re-delayed');
    throw new DelayedError();
  }

  const now = new Date();
  const gate = await acquireSendSlot(redis, {
    senderId: email.senderId,
    campaignId: email.campaignId,
    minIntervalMs: env.MIN_SEND_INTERVAL_MS,
    senderLimit: env.MAX_EMAILS_PER_HOUR_PER_SENDER,
    campaignLimit: email.campaign.hourlyLimit,
    now,
  });

  if (gate.kind === 'throttled') {
    // Too soon after this sender's previous email. Jitter avoids a thundering herd when several
    // jobs for one sender are all due at the same instant.
    const wait = gate.retryInMs + Math.floor(Math.random() * Math.min(env.MIN_SEND_INTERVAL_MS, 250));
    await job.moveToDelayed(Date.now() + wait, token);
    throw new DelayedError();
  }

  if (gate.kind === 'limited') {
    const limit = gate.scope === 'sender' ? env.MAX_EMAILS_PER_HOUR_PER_SENDER : email.campaign.hourlyLimit;
    const targetId = gate.scope === 'sender' ? email.senderId : email.campaignId;
    const runAt = await deferToNextWindow(redis, {
      scope: gate.scope,
      targetId,
      limit,
      minIntervalMs: Math.max(env.MIN_SEND_INTERVAL_MS, 1),
      now,
    });
    await prisma.email.update({ where: { id: email.id }, data: { scheduledAt: runAt, deferrals: { increment: 1 } } });
    await job.moveToDelayed(runAt.getTime(), token);
    await enqueueIndex([email.id]);
    logger.info({ emailId, scope: gate.scope, runAt }, 'hourly limit reached, email deferred');

    await notifyRateLimit({
      userId: email.userId,
      senderId: email.senderId,
      senderEmail: email.sender.email,
      scope: gate.scope,
      limit,
      window: hourWindowKey(now),
      campaignSubject: email.campaign.subject,
      resumesAt: runAt,
    });
    throw new DelayedError();
  }

  // From here on this job holds its sender's slot. It must always be released, otherwise the sender
  // would stay blocked until the 30 s lease expires.
  let attempted = false;
  try {
    const claim = await prisma.email.updateMany({
      where: { id: email.id, status: 'SCHEDULED' },
      data: { status: 'SENDING', attempts: { increment: 1 } },
    });
    if (claim.count === 0) return { skipped: 'claimed by another worker' };
    attempted = true;
    return await sendAndRecord(job, email);
  } finally {
    // Cooldown starts when the send FINISHED, so spacing holds for completion times as well as start times.
    await releaseSendSlot(redis, email.senderId, attempted ? env.MIN_SEND_INTERVAL_MS : 0).catch((err) =>
      logger.warn({ err: err.message }, 'could not release sender slot'),
    );
  }
}

type EmailForSend = NonNullable<Awaited<ReturnType<typeof loadEmail>>>;

const loadEmail = (id: string) =>
  prisma.email.findUnique({ where: { id }, include: { campaign: { include: { attachments: true } }, sender: true } });

async function sendAndRecord(job: Job<SendJobData>, email: EmailForSend): Promise<SendOutcome> {
  const emailId = email.id;
  try {
    const info = await transportFor(email.sender).sendMail({
      from: { name: email.sender.name, address: email.sender.email },
      to: email.toEmail,
      subject: email.campaign.subject,
      html: email.campaign.bodyHtml,
      text: email.campaign.bodyText,
      messageId: `<${email.id}@reachinbox.local>`,
      attachments: email.campaign.attachments.map((a) => ({ filename: a.filename, path: a.storagePath, contentType: a.mimeType })),
    });

    // The message has been ACCEPTED by the SMTP server. From here nothing may turn this email back into
    // SCHEDULED or throw, otherwise BullMQ would retry and the recipient would get a duplicate.
    try {
      await prisma.email.updateMany({
        // never overwrite a state that was set while we were sending (for example CANCELLED)
        where: { id: email.id, status: { in: ['SENDING', 'FAILED'] } },
        data: { status: 'SENT', sentAt: new Date(), messageId: info.messageId ?? null, previewUrl: previewUrlOf(info), lastError: null },
      });
      await enqueueIndex([email.id]);
    } catch (bookkeepingErr) {
      // Row stays SENDING; the stalled/boot reconciliation marks it FAILED (delivery unknown) instead of re-sending.
      logger.error({ emailId, err: (bookkeepingErr as Error).message }, 'delivered but could not record the result');
    }
    logger.info({ emailId, to: email.toEmail, from: email.sender.email }, 'email sent');
    return { sent: true, messageId: info.messageId };
  } catch (err) {
    const message = (err as Error).message.slice(0, 500);
    const isLastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    await prisma.email.update({
      where: { id: email.id },
      data: isLastAttempt
        ? { status: 'FAILED', lastError: message, sentAt: new Date() }
        : { status: 'SCHEDULED', lastError: message },
    });
    await enqueueIndex([email.id]);
    logger.warn({ emailId, err: message, isLastAttempt }, 'send failed');
    throw err; // BullMQ applies the retry/backoff policy and shows the failure in Bull Board
  }
}
