import type { RequestHandler } from 'express';
import { env } from '../../config/env';
import { unauthorized } from '../../lib/errors';
import { prisma } from '../../lib/prisma';

export const requireAuth: RequestHandler = (req, _res, next) => {
  const id = req.session.userId;
  if (!id) throw unauthorized();
  req.userId = id;
  next();
};

/** For pages opened directly in the browser (Bull Board): bounce to the login screen instead of returning JSON. */
export const requireAuthPage: RequestHandler = (req, res, next) => {
  const id = req.session.userId;
  if (!id) return res.redirect(`${env.WEB_ORIGIN}/login`);
  req.userId = id;
  next();
};

/**
 * Operator-only pages (the BullMQ dashboard can pause, empty or edit every user's jobs). Being logged in is
 * NOT enough: the account's email must be in ADMIN_EMAILS. An empty list means nobody, so it fails closed.
 */
export const requireAdminPage: RequestHandler = async (req, res, next) => {
  const id = req.session.userId;
  if (!id) return res.redirect(`${env.WEB_ORIGIN}/login`);
  const user = await prisma.user.findUnique({ where: { id }, select: { email: true } });
  if (!user || !env.ADMIN_EMAILS.includes(user.email.toLowerCase())) {
    return res.status(403).type('text/plain').send('Forbidden: this page is for operators only.');
  }
  req.userId = id;
  next();
};
