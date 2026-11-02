import type { Redis } from 'ioredis';
import { hourWindowKey, nextHourStart } from '@reachinbox/shared';

const HOUR_MS = 3_600_000;

/** How long a send may hold its sender's slot before the lease expires (covers a crashed worker). */
export const SEND_LEASE_MS = 30_000;

/**
 * One atomic step that answers "may this sender send right now?".
 * Running it as a Lua script means N workers (or N parallel jobs in one worker) can never both
 * read "49/50" and both send: Redis executes the whole script before running anything else.
 *
 * KEYS[1] throttle key    (per sender, PX = MIN_SEND_INTERVAL_MS)
 * KEYS[2] sender hour counter
 * KEYS[3] campaign hour counter
 * ARGV    minIntervalMs, senderLimit, campaignLimit, counterTtlSeconds, leaseMs
 *
 * Returns {0}                  -> OK, counters incremented and throttle armed
 *         {1, retryInMs}       -> too soon after the previous send of this sender
 *         {2, 1}               -> sender hourly limit reached
 *         {2, 2}               -> campaign hourly limit reached
 *
 * The hourly limits are checked before the throttle so a sender that is out of quota is deferred to
 * the next hour instead of spinning on short throttle delays.
 */
const ACQUIRE_LUA = `
local senderCount = tonumber(redis.call('GET', KEYS[2]) or '0')
if senderCount >= tonumber(ARGV[2]) then return {2, 1} end
local campaignCount = tonumber(redis.call('GET', KEYS[3]) or '0')
if campaignCount >= tonumber(ARGV[3]) then return {2, 2} end
local pttl = redis.call('PTTL', KEYS[1])
if pttl > 0 then
  if redis.call('GET', KEYS[1]) == 'busy' then return {1, 100} end
  return {1, pttl}
end
if tonumber(ARGV[1]) > 0 then redis.call('SET', KEYS[1], 'busy', 'PX', tonumber(ARGV[1]) + tonumber(ARGV[5])) end
redis.call('INCR', KEYS[2])
redis.call('EXPIRE', KEYS[2], ARGV[4])
redis.call('INCR', KEYS[3])
redis.call('EXPIRE', KEYS[3], ARGV[4])
return {0, 0}
`;

export type SlotResult =
  | { kind: 'ok' }
  | { kind: 'throttled'; retryInMs: number }
  | { kind: 'limited'; scope: 'sender' | 'campaign' };

export interface AcquireParams {
  senderId: string;
  campaignId: string;
  minIntervalMs: number;
  senderLimit: number;
  campaignLimit: number;
  now?: Date;
}

export const keys = {
  throttle: (senderId: string) => `throttle:sender:${senderId}`,
  senderHour: (senderId: string, window: string) => `rl:sender:${senderId}:${window}`,
  campaignHour: (campaignId: string, window: string) => `rl:campaign:${campaignId}:${window}`,
  deferRank: (scope: 'sender' | 'campaign', id: string, window: string) => `rl:deferq:${scope}:${id}:${window}`,
  slackNotified: (userId: string, senderId: string, window: string) => `slack:notified:${userId}:${senderId}:${window}`,
};

export async function acquireSendSlot(redis: Redis, p: AcquireParams): Promise<SlotResult> {
  const window = hourWindowKey(p.now ?? new Date());
  const res = (await redis.eval(
    ACQUIRE_LUA,
    3,
    keys.throttle(p.senderId),
    keys.senderHour(p.senderId, window),
    keys.campaignHour(p.campaignId, window),
    p.minIntervalMs,
    p.senderLimit,
    p.campaignLimit,
    2 * 3600,
    SEND_LEASE_MS,
  )) as [number, number];

  if (res[0] === 0) return { kind: 'ok' };
  if (res[0] === 1) return { kind: 'throttled', retryInMs: Math.max(res[1], 1) };
  return { kind: 'limited', scope: res[1] === 1 ? 'sender' : 'campaign' };
}

/**
 * Called when a send attempt ends (success, failure or skipped). It turns the in-flight lease into a
 * cooldown of `cooldownMs`, so the next send from this sender starts at least that long after THIS one
 * FINISHED. That is what makes the minimum delay hold for both start and completion times even when
 * SMTP latency varies. Pass 0 when nothing was sent, to free the slot immediately.
 */
export async function releaseSendSlot(redis: Redis, senderId: string, cooldownMs: number): Promise<void> {
  const key = keys.throttle(senderId);
  if (cooldownMs > 0) await redis.set(key, 'cooldown', 'PX', cooldownMs);
  else await redis.del(key);
}

/**
 * Where to put a job that hit the hourly limit. Every deferred job takes the next number in a
 * Redis counter (per scope + target window), and the number maps to a concrete slot:
 *
 *   slot = nextWindowStart + floor(rank / limit) hours + (rank % limit) * minInterval
 *
 * Jobs are therefore re-laid in the order they were bounced, `limit` per hour, instead of all
 * piling up at the top of the next hour. Nothing is dropped or failed.
 */
export async function deferToNextWindow(
  redis: Redis,
  p: { scope: 'sender' | 'campaign'; targetId: string; limit: number; minIntervalMs: number; now?: Date },
): Promise<Date> {
  const next = nextHourStart(p.now ?? new Date());
  const key = keys.deferRank(p.scope, p.targetId, hourWindowKey(next));
  const rank = (await redis.incr(key)) - 1;
  await redis.expire(key, 6 * 3600);
  const offsetMs = Math.floor(rank / p.limit) * HOUR_MS + (rank % p.limit) * p.minIntervalMs;
  return new Date(next.getTime() + offsetMs);
}
