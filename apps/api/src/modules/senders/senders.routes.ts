import { Router } from 'express';
import type { SenderDto } from '@reachinbox/shared';
import { prisma } from '../../lib/prisma';
import { requireAuth } from '../auth/auth.middleware';

export const sendersRouter = Router();

sendersRouter.get('/', requireAuth, async (_req, res) => {
  const senders = await prisma.sender.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true, email: true } });
  res.json(senders satisfies SenderDto[]);
});
