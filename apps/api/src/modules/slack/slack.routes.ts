import { Router } from 'express';
import { env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import { encrypt, signState, verifyState } from '../../lib/crypto';
import { HttpError } from '../../lib/errors';
import { logger } from '../../lib/logger';
import { requireAuth } from '../auth/auth.middleware';

export const slackRouter = Router();

const callbackUrl = () => `${env.API_PUBLIC_URL}/api/integrations/slack/callback`;

/** Step 1: send the logged-in user to Slack's consent screen, where they pick a channel. */
slackRouter.get('/connect', requireAuth, (req, res) => {
  if (!env.SLACK_CLIENT_ID || !env.SLACK_CLIENT_SECRET) {
    throw new HttpError(501, 'SLACK_NOT_CONFIGURED', 'Slack is not configured on this server');
  }
  const params = new URLSearchParams({
    client_id: env.SLACK_CLIENT_ID,
    scope: 'incoming-webhook',
    redirect_uri: callbackUrl(),
    // The callback comes back through the public tunnel URL, where this browser has no session cookie,
    // so who is connecting travels inside a signed, expiring `state`.
    state: signState({ userId: req.userId }),
  });
  res.redirect(`https://slack.com/oauth/v2/authorize?${params}`);
});

interface SlackAccessResponse {
  ok: boolean;
  error?: string;
  team?: { name?: string };
  incoming_webhook?: { url: string; channel: string };
}

/** Step 2: Slack redirects here with a code; exchange it for the channel's webhook URL and store it. */
slackRouter.get('/callback', async (req, res) => {
  const back = (result: 'connected' | 'error' | 'cancelled') => res.redirect(`${env.WEB_ORIGIN}/scheduled?slack=${result}`);
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined); // ?state=a&state=b arrives as an array
  const code = str(req.query.code);
  const state = str(req.query.state);
  const error = str(req.query.error);

  const claims = verifyState<{ userId: string }>(state);
  if (!claims) return back('error');
  if (error || !code) return back('cancelled');

  try {
    const tokenRes = await fetch('https://slack.com/api/oauth.v2.access', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: env.SLACK_CLIENT_ID,
        client_secret: env.SLACK_CLIENT_SECRET,
        code,
        redirect_uri: callbackUrl(),
      }),
      signal: AbortSignal.timeout(8000),
    });
    const data = (await tokenRes.json()) as SlackAccessResponse;
    if (!data.ok || !data.incoming_webhook) throw new Error(data.error ?? 'no incoming_webhook in response');

    const values = {
      teamName: data.team?.name ?? 'Slack',
      channel: data.incoming_webhook.channel,
      webhookUrl: encrypt(data.incoming_webhook.url),
    };
    await prisma.slackIntegration.upsert({
      where: { userId: claims.userId },
      create: { userId: claims.userId, ...values },
      update: values,
    });
    back('connected');
  } catch (err) {
    logger.error({ err: (err as Error).message }, 'slack oauth failed');
    back('error');
  }
});

slackRouter.delete('/', requireAuth, async (req, res) => {
  await prisma.slackIntegration.deleteMany({ where: { userId: req.userId } });
  res.status(204).end();
});
