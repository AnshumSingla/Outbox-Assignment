import fs from 'node:fs';
import { Router } from 'express';
import { listEmailsQuerySchema, patchEmailSchema } from '@reachinbox/shared';
import { prisma } from '../../lib/prisma';
import { conflict, notFound } from '../../lib/errors';
import { emailQueue, enqueueIndex } from '../../queues';
import { requireAuth } from '../auth/auth.middleware';
import { countEmails, getEmail, listEmails } from './emails.service';

export const emailsRouter = Router();
emailsRouter.use(requireAuth);

emailsRouter.get('/', async (req, res) => {
  res.json(await listEmails(req.userId, listEmailsQuerySchema.parse(req.query)));
});

emailsRouter.get('/counts', async (req, res) => {
  res.json(await countEmails(req.userId));
});

emailsRouter.get('/:id', async (req, res) => {
  const email = await getEmail(req.userId, req.params.id);
  if (!email) throw notFound('Email not found');
  res.json(email);
});

emailsRouter.patch('/:id', async (req, res) => {
  const patch = patchEmailSchema.parse(req.body);
  const result = await prisma.email.updateMany({ where: { id: req.params.id, userId: req.userId, trashed: false }, data: patch });
  if (result.count === 0) throw notFound('Email not found');
  await enqueueIndex([req.params.id]);
  res.json(await getEmail(req.userId, req.params.id));
});

/**
 * Scheduled email -> cancel it (status CANCELLED, delayed job removed).
 * Sent/failed email -> move it to trash (hidden from the lists).
 */
emailsRouter.delete('/:id', async (req, res) => {
  const email = await prisma.email.findFirst({ where: { id: req.params.id, userId: req.userId } });
  if (!email) throw notFound('Email not found');

  if (email.status === 'SENDING') throw conflict('This email is being sent right now and cannot be cancelled');

  if (email.status === 'SCHEDULED') {
    // Guarded update: if a worker claimed it a millisecond ago this affects 0 rows.
    const cancelled = await prisma.email.updateMany({
      where: { id: email.id, status: 'SCHEDULED' },
      data: { status: 'CANCELLED', trashed: true },
    });
    if (cancelled.count === 0) throw conflict('This email is being sent right now and cannot be cancelled');
    await emailQueue.remove(email.id).catch(() => undefined); // already gone or locked: the status guard covers it
  } else {
    await prisma.email.update({ where: { id: email.id }, data: { trashed: true } });
  }
  await enqueueIndex([email.id]);
  res.status(204).end();
});

export const attachmentsRouter = Router();

attachmentsRouter.get('/:id', requireAuth, async (req, res) => {
  const attachment = await prisma.attachment.findFirst({
    where: { id: String(req.params.id), campaign: { userId: req.userId } },
  });
  if (!attachment || !fs.existsSync(attachment.storagePath)) throw notFound('Attachment not found');
  res.download(attachment.storagePath, attachment.filename);
});
