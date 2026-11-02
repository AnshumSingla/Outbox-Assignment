const HOUR_MS = 60 * 60 * 1000;

export interface PlanInput {
  /** Number of recipients to schedule. */
  count: number;
  /** When the first email should go out. */
  startAt: Date;
  /** Gap between two consecutive emails of the batch, in ms. */
  delayMs: number;
  /** Max emails per hour for this batch. */
  hourlyLimit: number;
}

/**
 * Spreads a batch over time so it never exceeds `hourlyLimit` per hour (counted from `startAt`)
 * and keeps `delayMs` between neighbours. Pure and deterministic, so the browser can preview the
 * exact schedule the server will persist.
 *
 *   slot(i) = startAt + floor(i / hourlyLimit) * 1h + (i mod hourlyLimit) * delayMs
 *
 * If `hourlyLimit * delayMs` is longer than an hour the slots would overlap the next window, so the
 * window length grows to fit (the spacing wins over the hour boundary).
 */
export function planSlots({ count, startAt, delayMs, hourlyLimit }: PlanInput): Date[] {
  if (!Number.isInteger(count) || count < 0) throw new RangeError('count must be a non-negative integer');
  if (!Number.isInteger(hourlyLimit) || hourlyLimit < 1) throw new RangeError('hourlyLimit must be >= 1');
  if (!Number.isFinite(delayMs) || delayMs < 0) throw new RangeError('delayMs must be >= 0');

  const windowMs = Math.max(HOUR_MS, hourlyLimit * delayMs);
  const base = startAt.getTime();
  const slots: Date[] = [];
  for (let i = 0; i < count; i++) {
    const window = Math.floor(i / hourlyLimit);
    const offset = i % hourlyLimit;
    slots.push(new Date(base + window * windowMs + offset * delayMs));
  }
  return slots;
}

/** Clock-hour bucket used by the Redis counters, e.g. "2026110307" (UTC). */
export function hourWindowKey(at: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${at.getUTCFullYear()}${p(at.getUTCMonth() + 1)}${p(at.getUTCDate())}${p(at.getUTCHours())}`;
}

/** Start (UTC) of the clock hour that follows `at`. */
export function nextHourStart(at: Date): Date {
  const d = new Date(at);
  d.setUTCMinutes(0, 0, 0);
  return new Date(d.getTime() + HOUR_MS);
}
