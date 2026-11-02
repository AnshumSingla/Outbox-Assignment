import { describe, expect, it } from 'vitest';
import { hourWindowKey, nextHourStart, planSlots } from './planner';

const start = new Date('2026-11-03T10:00:00.000Z');

describe('planSlots', () => {
  it('keeps the configured delay between emails inside a window', () => {
    const slots = planSlots({ count: 3, startAt: start, delayMs: 2000, hourlyLimit: 10 });
    expect(slots.map((s) => s.getTime() - start.getTime())).toEqual([0, 2000, 4000]);
  });

  it('moves to the next hour once the hourly limit is filled', () => {
    const slots = planSlots({ count: 5, startAt: start, delayMs: 1000, hourlyLimit: 2 });
    const offsets = slots.map((s) => s.getTime() - start.getTime());
    expect(offsets).toEqual([0, 1000, 3_600_000, 3_601_000, 7_200_000]);
  });

  it('never schedules more than hourlyLimit emails in one window for 1000 recipients', () => {
    const slots = planSlots({ count: 1000, startAt: start, delayMs: 2000, hourlyLimit: 50 });
    expect(slots).toHaveLength(1000);
    const perWindow = new Map<number, number>();
    for (const s of slots) {
      const w = Math.floor((s.getTime() - start.getTime()) / 3_600_000);
      perWindow.set(w, (perWindow.get(w) ?? 0) + 1);
    }
    expect(Math.max(...perWindow.values())).toBe(50);
    expect(perWindow.size).toBe(20);
  });

  it('is monotonic so order is preserved', () => {
    const slots = planSlots({ count: 200, startAt: start, delayMs: 500, hourlyLimit: 7 });
    for (let i = 1; i < slots.length; i++) expect(slots[i]!.getTime()).toBeGreaterThan(slots[i - 1]!.getTime());
  });

  it('stretches the window when hourlyLimit * delay exceeds an hour', () => {
    const slots = planSlots({ count: 3, startAt: start, delayMs: 3_600_000, hourlyLimit: 2 });
    expect(slots[2]!.getTime() - start.getTime()).toBe(7_200_000);
  });

  it('rejects invalid input', () => {
    expect(() => planSlots({ count: 1, startAt: start, delayMs: 0, hourlyLimit: 0 })).toThrow();
    expect(() => planSlots({ count: 1, startAt: start, delayMs: -1, hourlyLimit: 1 })).toThrow();
  });
});

describe('hour windows', () => {
  it('builds a UTC clock-hour key', () => {
    expect(hourWindowKey(new Date('2026-11-03T07:59:59.999Z'))).toBe('2026110307');
  });
  it('finds the next hour boundary', () => {
    expect(nextHourStart(new Date('2026-11-03T07:59:59.999Z')).toISOString()).toBe('2026-11-03T08:00:00.000Z');
    expect(nextHourStart(new Date('2026-11-03T23:10:00.000Z')).toISOString()).toBe('2026-11-04T00:00:00.000Z');
  });
});
