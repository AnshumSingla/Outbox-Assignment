import type { RequestHandler } from 'express';
import { env } from '../../config/env';
import { unauthorized } from '../../lib/errors';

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
