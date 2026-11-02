import { Router } from 'express';
import type { AppConfigDto } from '@reachinbox/shared';
import { env } from '../../config/env';
import { requireAuth } from '../auth/auth.middleware';

export const configRouter = Router();

/** Server-side limits the compose form needs, so it can show them instead of silently clamping. */
configRouter.get('/', requireAuth, (_req, res) => {
  const body: AppConfigDto = {
    maxEmailsPerHourPerSender: env.MAX_EMAILS_PER_HOUR_PER_SENDER,
    minSendIntervalSeconds: env.MIN_SEND_INTERVAL_MS / 1000,
    maxAttachmentMb: env.MAX_ATTACHMENT_MB,
    maxAttachments: 5,
  };
  res.json(body);
});
