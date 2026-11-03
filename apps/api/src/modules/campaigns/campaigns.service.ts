import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { planSlots, type CreateCampaignInput, type CreateCampaignResponse } from '@reachinbox/shared';
import { env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import { HttpError, badRequest } from '../../lib/errors';
import { htmlToText, sanitizeBody } from '../../lib/html';
import { enqueueIndex, enqueueSends } from '../../queues';

export interface UploadedAttachment {
  filename: string;
  mimeType: string;
  size: number;
  storagePath: string;
}

const INSERT_CHUNK = 1000;

/**
 * 1. validate + clamp pacing settings
 * 2. plan one slot per recipient (pure function, see @reachinbox/shared)
 * 3. persist campaign + email rows in ONE transaction (source of truth)
 * 4. only after the commit, enqueue the BullMQ delayed jobs (jobId = email id, so it is idempotent)
 *
 * If the process dies between 3 and 4 the rows exist without jobs; the worker's reconciler
 * re-creates the missing jobs on its next start.
 */
export async function createCampaign(
  userId: string,
  input: CreateCampaignInput,
  files: UploadedAttachment[],
): Promise<CreateCampaignResponse> {
  const sender = await prisma.sender.findUnique({ where: { id: input.senderId } });
  if (!sender) throw badRequest('That sender no longer exists', { senderId: 'Choose a sender' });

  const now = new Date();
  let startAt = input.startAt ? new Date(input.startAt) : now;
  if (startAt < now) startAt = now; // "send later" picked a moment that has already passed

  const hourlyLimit = Math.min(input.hourlyLimit, env.MAX_EMAILS_PER_HOUR_PER_SENDER);
  // Never plan tighter than the worker's own throttle, or jobs would just bounce off it.
  const delayMs = Math.max(Math.round(input.delaySeconds * 1000), env.MIN_SEND_INTERVAL_MS);

  const recipients = [...new Set(input.recipients)];
  const slots = planSlots({ count: recipients.length, startAt, delayMs, hourlyLimit });

  const bodyHtml = sanitizeBody(input.bodyHtml);
  const bodyText = htmlToText(bodyHtml);
  if (!bodyText) throw badRequest('The message body is empty', { bodyHtml: 'Write a message' });

  // Per-user ceilings: one account must not be able to monopolise the shared sender pool, the queue or the disk.
  const [pending, stored] = await Promise.all([
    prisma.email.count({ where: { userId, status: { in: ['SCHEDULED', 'SENDING'] } } }),
    prisma.attachment.aggregate({ where: { campaign: { userId } }, _sum: { size: true } }),
  ]);
  if (pending + recipients.length > env.MAX_PENDING_EMAILS_PER_USER) {
    throw new HttpError(
      429,
      'TOO_MANY_PENDING',
      `You already have ${pending} emails waiting and the limit is ${env.MAX_PENDING_EMAILS_PER_USER}. Wait for some to send or cancel them.`,
    );
  }
  const uploadBytes = files.reduce((n, f) => n + f.size, 0);
  if ((stored._sum.size ?? 0) + uploadBytes > env.MAX_UPLOAD_MB_PER_USER * 1024 * 1024) {
    throw new HttpError(413, 'UPLOAD_QUOTA', `Attachment storage is limited to ${env.MAX_UPLOAD_MB_PER_USER} MB per account.`);
  }

  const campaignId = randomUUID();
  const rows = recipients.map((toEmail, i) => ({
    id: randomUUID(),
    campaignId,
    userId,
    senderId: sender.id,
    toEmail,
    scheduledAt: slots[i]!,
  }));

  await prisma.$transaction(
    async (tx) => {
      await tx.campaign.create({
        data: {
          id: campaignId,
          userId,
          senderId: sender.id,
          subject: input.subject,
          bodyHtml,
          bodyText,
          startAt,
          delayMs,
          hourlyLimit,
          attachments: { create: files.map((f) => ({ ...f })) },
        },
      });
      for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
        await tx.email.createMany({ data: rows.slice(i, i + INSERT_CHUNK) });
      }
    },
    { timeout: 60_000, maxWait: 10_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
  );

  await enqueueSends(rows);
  await enqueueIndex(rows.map((r) => r.id));

  return {
    campaignId,
    count: rows.length,
    firstAt: slots[0]!.toISOString(),
    lastAt: slots[slots.length - 1]!.toISOString(),
  };
}
