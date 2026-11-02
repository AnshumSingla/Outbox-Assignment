import express from 'express';
import session from 'express-session';
import { RedisStore } from 'connect-redis';
import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import { env, isProd } from './config/env';
import { redis } from './lib/redis';
import { errorHandler, notFound } from './lib/errors';
import { emailQueue, indexQueue } from './queues';
import { authRouter } from './modules/auth/auth.routes';
import { requireAuthPage } from './modules/auth/auth.middleware';
import { configRouter } from './modules/config/config.routes';
import { sendersRouter } from './modules/senders/senders.routes';
import { campaignsRouter } from './modules/campaigns/campaigns.routes';
import { attachmentsRouter, emailsRouter } from './modules/emails/emails.routes';
import { slackRouter } from './modules/slack/slack.routes';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(express.json({ limit: '1mb' }));
  app.use(
    session({
      name: 'sid',
      store: new RedisStore({ client: redis, prefix: 'sess:' }),
      secret: env.SESSION_SECRET,
      resave: false,
      saveUninitialized: false,
      cookie: { httpOnly: true, sameSite: 'lax', secure: isProd ? 'auto' : false, maxAge: 7 * 24 * 3600 * 1000 },
    }),
  );

  app.get('/health', (_req, res) => res.json({ ok: true }));

  app.use('/api/auth', authRouter);
  app.use('/api/config', configRouter);
  app.use('/api/senders', sendersRouter);
  app.use('/api/campaigns', campaignsRouter);
  app.use('/api/emails', emailsRouter);
  app.use('/api/attachments', attachmentsRouter);
  app.use('/api/integrations/slack', slackRouter);

  // Live BullMQ dashboard (delayed / active / completed / failed counts, per job state).
  const boardAdapter = new ExpressAdapter();
  boardAdapter.setBasePath('/admin/queues');
  createBullBoard({ queues: [new BullMQAdapter(emailQueue), new BullMQAdapter(indexQueue)], serverAdapter: boardAdapter });
  app.use('/admin/queues', requireAuthPage, boardAdapter.getRouter());

  app.use('/api', (_req, _res, next) => next(notFound('Route not found')));
  app.use(errorHandler);
  return app;
}
