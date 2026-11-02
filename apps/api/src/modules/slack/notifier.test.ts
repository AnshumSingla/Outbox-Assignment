import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hourWindowKey } from '@reachinbox/shared';
import { prisma } from '../../lib/prisma';
import { redis } from '../../lib/redis';
import { encrypt } from '../../lib/crypto';
import { keys } from '../../scheduler/rateLimiter';
import { notifyRateLimit, type RateLimitAlert } from './notifier';

const reachable = await Promise.all([prisma.$queryRaw`select 1`, redis.ping()]).then(() => true, () => false);

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

const users: string[] = [];
const redisKeys: string[] = [];

async function userWithSlack(connected: boolean) {
  const user = await prisma.user.create({
    data: {
      email: `${randomUUID()}@test.local`,
      name: 'Slack Test',
      ...(connected ? { slack: { create: { teamName: 'T', channel: '#alerts', webhookUrl: encrypt('https://hooks.slack.test/services/abc') } } } : {}),
    },
  });
  users.push(user.id);
  return user;
}

const alertFor = (userId: string, senderId = `s-${randomUUID()}`): RateLimitAlert => {
  const window = hourWindowKey(new Date());
  redisKeys.push(keys.slackNotified(userId, senderId, window));
  return { userId, senderId, senderEmail: 'sender@ethereal.email', scope: 'sender', limit: 50, window, campaignSubject: 'Launch', resumesAt: new Date('2026-11-03T11:00:00Z') };
};

beforeEach(() => fetchMock.mockReset().mockResolvedValue({ ok: true, status: 200, text: async () => 'ok' }));
afterEach(async () => {
  if (redisKeys.length) await redis.del(...redisKeys.splice(0));
});
afterAll(async () => {
  if (reachable) await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
  await redis.quit();
});

describe.skipIf(!reachable)('notifyRateLimit', () => {
  it('posts a real message to the connected webhook', async () => {
    const user = await userWithSlack(true);
    await notifyRateLimit(alertFor(user.id));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://hooks.slack.test/services/abc');
    expect(JSON.parse(init.body).text).toContain('hourly limit of 50');
  });

  it('does nothing, and does not crash, when the user has not connected Slack', async () => {
    const user = await userWithSlack(false);
    await expect(notifyRateLimit(alertFor(user.id))).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('starts notifying as soon as Slack is connected later (no redeploy)', async () => {
    const user = await userWithSlack(false);
    const alert = alertFor(user.id);
    await notifyRateLimit(alert);
    expect(fetchMock).not.toHaveBeenCalled();

    await prisma.slackIntegration.create({ data: { userId: user.id, teamName: 'T', channel: '#alerts', webhookUrl: encrypt('https://hooks.slack.test/services/abc') } });
    await notifyRateLimit(alert);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('sends one alert per sender per hour, not one per bounced job', async () => {
    const user = await userWithSlack(true);
    const alert = alertFor(user.id);
    await Promise.all(Array.from({ length: 10 }, () => notifyRateLimit(alert)));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('removes the integration when Slack says the webhook is gone', async () => {
    const user = await userWithSlack(true);
    fetchMock.mockResolvedValue({ ok: false, status: 404, text: async () => 'no_service' });
    await notifyRateLimit(alertFor(user.id));
    expect(await prisma.slackIntegration.findUnique({ where: { userId: user.id } })).toBeNull();
  });

  it('swallows network errors so sending is never affected', async () => {
    const user = await userWithSlack(true);
    const failing = vi.fn(async () => {
      throw new Error('ECONNRESET');
    });
    vi.stubGlobal('fetch', failing);
    try {
      await expect(notifyRateLimit(alertFor(user.id))).resolves.toBeUndefined();
      expect(failing).toHaveBeenCalledTimes(1);
    } finally {
      vi.stubGlobal('fetch', fetchMock);
    }
  });
});
