import { prisma } from '../../lib/prisma';
import { redis } from '../../lib/redis';
import { decrypt } from '../../lib/crypto';
import { logger } from '../../lib/logger';
import { keys } from '../../scheduler/rateLimiter';

export interface RateLimitAlert {
  userId: string;
  senderId: string;
  senderEmail: string;
  scope: 'sender' | 'campaign';
  limit: number;
  window: string;
  campaignSubject: string;
  resumesAt: Date;
}

/** POSTs to a Slack incoming webhook. Returns false when the webhook itself is gone (revoked/deleted). */
export async function postToSlack(webhookUrl: string, text: string): Promise<{ ok: boolean; webhookGone: boolean }> {
  const res = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
    signal: AbortSignal.timeout(5000),
  });
  if (res.ok) return { ok: true, webhookGone: false };
  const body = await res.text().catch(() => '');
  const gone = res.status === 404 || res.status === 410 || /no_service|invalid_token|channel_is_archived|channel_not_found|token_revoked/.test(body);
  logger.warn({ status: res.status, body: body.slice(0, 120) }, 'slack webhook rejected the message');
  return { ok: false, webhookGone: gone };
}

/**
 * Called by the worker the moment an hourly limit is hit. Never throws: a missing or broken Slack
 * connection must not affect sending. Not connected => silently skipped; connecting later just works
 * because the integration is looked up on every alert.
 */
export async function notifyRateLimit(alert: RateLimitAlert): Promise<void> {
  try {
    const integration = await prisma.slackIntegration.findUnique({ where: { userId: alert.userId } });
    if (!integration) return;

    // One alert per (user, sender, hour) instead of one per bounced job.
    const first = await redis.set(keys.slackNotified(alert.userId, alert.senderId, alert.window), '1', 'EX', 2 * 3600, 'NX');
    if (!first) return;

    const who = alert.scope === 'sender' ? `Sender *${alert.senderEmail}*` : `A batch from *${alert.senderEmail}*`;
    const text =
      `:warning: ${who} hit its hourly limit of ${alert.limit} emails.\n` +
      `Remaining emails for "${alert.campaignSubject}" are not dropped, they resume from ` +
      `${alert.resumesAt.toISOString().replace('T', ' ').slice(0, 16)} UTC.`;

    const result = await postToSlack(decrypt(integration.webhookUrl), text);
    if (!result.ok && result.webhookGone) {
      await prisma.slackIntegration.delete({ where: { userId: alert.userId } }).catch(() => undefined);
      logger.info({ userId: alert.userId }, 'slack webhook was revoked, integration removed');
    }
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'slack notification failed');
  }
}
