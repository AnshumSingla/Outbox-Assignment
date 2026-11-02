import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createRedis } from '../lib/redis';
import { acquireSendSlot, deferToNextWindow, keys, releaseSendSlot } from './rateLimiter';
import { hourWindowKey } from '@reachinbox/shared';

/** Integration tests: they run the real Lua script against the Redis from docker-compose. */
const redis = createRedis('test');
const reachable = await redis.ping().then(() => true, () => false);

const createdKeys = new Set<string>();
const track = (...k: string[]) => k.forEach((x) => createdKeys.add(x));

afterEach(async () => {
  if (createdKeys.size) await redis.del(...createdKeys);
  createdKeys.clear();
});
afterAll(() => redis.quit());

describe.skipIf(!reachable)('acquireSendSlot (Lua)', () => {
  const now = new Date('2026-11-03T10:15:00.000Z');
  const window = hourWindowKey(now);
  const ids = () => ({ senderId: `s-${randomUUID()}`, campaignId: `c-${randomUUID()}` });

  const trackFor = ({ senderId, campaignId }: { senderId: string; campaignId: string }) =>
    track(keys.throttle(senderId), keys.senderHour(senderId, window), keys.campaignHour(campaignId, window));

  it('lets exactly `limit` of 100 parallel callers through, never more', async () => {
    const { senderId, campaignId } = ids();
    trackFor({ senderId, campaignId });
    const results = await Promise.all(
      Array.from({ length: 100 }, () =>
        acquireSendSlot(redis, { senderId, campaignId, minIntervalMs: 0, senderLimit: 10, campaignLimit: 1000, now }),
      ),
    );
    expect(results.filter((r) => r.kind === 'ok')).toHaveLength(10);
    expect(results.filter((r) => r.kind === 'limited')).toHaveLength(90);
    expect(await redis.get(keys.senderHour(senderId, window))).toBe('10');
  });

  it('applies the batch limit when it is lower than the sender limit', async () => {
    const { senderId, campaignId } = ids();
    trackFor({ senderId, campaignId });
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        acquireSendSlot(redis, { senderId, campaignId, minIntervalMs: 0, senderLimit: 50, campaignLimit: 5, now }),
      ),
    );
    expect(results.filter((r) => r.kind === 'ok')).toHaveLength(5);
    expect(results.find((r) => r.kind === 'limited')).toMatchObject({ scope: 'campaign' });
  });

  it('serialises sends per sender: one in flight at a time, then the minimum delay AFTER it finished', async () => {
    const { senderId, campaignId } = ids();
    trackFor({ senderId, campaignId });
    const base = { senderId, campaignId, minIntervalMs: 800, senderLimit: 50, campaignLimit: 50, now };

    expect(await acquireSendSlot(redis, base)).toEqual({ kind: 'ok' });
    // still in flight: a second caller is told to come back almost immediately, and never gets in
    const whileBusy = await Promise.all(Array.from({ length: 10 }, () => acquireSendSlot(redis, base)));
    expect(whileBusy.every((r) => r.kind === 'throttled')).toBe(true);

    // the send finished: now the cooldown counts from the FINISH time
    await releaseSendSlot(redis, senderId, 800);
    const cooling = await acquireSendSlot(redis, base);
    expect(cooling.kind).toBe('throttled');
    if (cooling.kind === 'throttled') expect(cooling.retryInMs).toBeGreaterThan(100);
    expect(cooling.kind === 'throttled' && cooling.retryInMs <= 800).toBe(true);
    await new Promise((r) => setTimeout(r, 850));
    expect(await acquireSendSlot(redis, base)).toEqual({ kind: 'ok' });
  });

  it('releasing with no cooldown frees the sender at once (nothing was sent)', async () => {
    const { senderId, campaignId } = ids();
    trackFor({ senderId, campaignId });
    const base = { senderId, campaignId, minIntervalMs: 5000, senderLimit: 50, campaignLimit: 50, now };
    expect((await acquireSendSlot(redis, base)).kind).toBe('ok');
    await releaseSendSlot(redis, senderId, 0);
    expect((await acquireSendSlot(redis, base)).kind).toBe('ok');
  });

  it('throttles senders independently of each other', async () => {
    const a = ids();
    const b = ids();
    trackFor(a);
    trackFor(b);
    const opts = { minIntervalMs: 5000, senderLimit: 50, campaignLimit: 50, now };
    expect((await acquireSendSlot(redis, { ...a, ...opts })).kind).toBe('ok');
    expect((await acquireSendSlot(redis, { ...b, ...opts })).kind).toBe('ok');
  });

  it('a new clock hour starts with a fresh counter', async () => {
    const { senderId, campaignId } = ids();
    const nextHour = new Date('2026-11-03T11:00:00.000Z');
    trackFor({ senderId, campaignId });
    track(keys.senderHour(senderId, hourWindowKey(nextHour)), keys.campaignHour(campaignId, hourWindowKey(nextHour)));
    const base = { senderId, campaignId, minIntervalMs: 0, senderLimit: 1, campaignLimit: 10 };
    expect((await acquireSendSlot(redis, { ...base, now })).kind).toBe('ok');
    expect((await acquireSendSlot(redis, { ...base, now })).kind).toBe('limited');
    expect((await acquireSendSlot(redis, { ...base, now: nextHour })).kind).toBe('ok');
  });
});

describe.skipIf(!reachable)('deferToNextWindow', () => {
  it('re-lays bounced jobs `limit` per hour in bounce order, starting at the next hour', async () => {
    const targetId = `s-${randomUUID()}`;
    const now = new Date('2026-11-03T10:15:00.000Z');
    track(keys.deferRank('sender', targetId, hourWindowKey(new Date('2026-11-03T11:00:00.000Z'))));

    const slots: Date[] = [];
    for (let i = 0; i < 7; i++) slots.push(await deferToNextWindow(redis, { scope: 'sender', targetId, limit: 3, minIntervalMs: 2000, now }));

    const offsetsMs = slots.map((s) => s.getTime() - new Date('2026-11-03T11:00:00.000Z').getTime());
    expect(offsetsMs).toEqual([0, 2000, 4000, 3_600_000, 3_602_000, 3_604_000, 7_200_000]);
    for (let i = 1; i < slots.length; i++) expect(slots[i]!.getTime()).toBeGreaterThan(slots[i - 1]!.getTime());
  });

  it('hands out distinct ranks to parallel callers (no two jobs share a slot)', async () => {
    const targetId = `s-${randomUUID()}`;
    const now = new Date('2026-11-03T10:15:00.000Z');
    track(keys.deferRank('sender', targetId, hourWindowKey(new Date('2026-11-03T11:00:00.000Z'))));
    const slots = await Promise.all(Array.from({ length: 40 }, () => deferToNextWindow(redis, { scope: 'sender', targetId, limit: 10, minIntervalMs: 1000, now })));
    expect(new Set(slots.map((s) => s.getTime())).size).toBe(40);
  });
});
