// Tuned before the app config is imported.
process.env.ADMIN_EMAILS = 'admin-sec@test.local';
process.env.AUTH_RATE_LIMIT_PER_MINUTE = '6';

import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const { prisma } = await import('./lib/prisma');
const { redis } = await import('./lib/redis');
const { createApp } = await import('./app');
const { closeQueues, emailQueue } = await import('./queues');

const reachable = await Promise.all([prisma.$queryRaw`select 1`, redis.ping()]).then(() => true, () => false);

let server: Server;
let base = '';
const tag = Math.random().toString(36).slice(2, 8);
const emails: string[] = [];

async function signup(email: string) {
  emails.push(email);
  const res = await fetch(`${base}/api/auth/signup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Sec Test', email, password: 'password123' }),
  });
  expect(res.status).toBe(201);
  return (res.headers.getSetCookie()[0] ?? '').split(';')[0]!;
}

async function clearLimiter() {
  const keys = await redis.keys('rlauth:*');
  if (keys.length) await redis.del(...keys);
}

beforeAll(async () => {
  if (!reachable) return;
  await clearLimiter();
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server?.close();
  if (reachable) {
    await clearLimiter();
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
  }
  await closeQueues();
  await prisma.$disconnect();
  await redis.quit();
});

describe.skipIf(!reachable)('Bull Board is operator-only (audit finding admin-queues:bull-board-any-authenticated-user-full-control)', () => {
  it('redirects anonymous visitors to the login page', async () => {
    const res = await fetch(`${base}/admin/queues/`, { redirect: 'manual' });
    expect(res.status).toBe(302);
  });

  it('forbids an ordinary self-registered user from reading the board', async () => {
    const cookie = await signup(`user-${tag}@test.local`);
    const res = await fetch(`${base}/admin/queues/`, { headers: { cookie } });
    expect(res.status).toBe(403);
  });

  it('forbids an ordinary user from mutating the queue (pause, obliterate, add) and leaves the queue untouched', async () => {
    const cookie = await signup(`user2-${tag}@test.local`);
    for (const [method, path] of [
      ['PUT', '/admin/queues/api/queues/email-send/pause'],
      ['PUT', '/admin/queues/api/queues/email-send/obliterate'],
      ['POST', '/admin/queues/api/queues/email-send/add'],
    ] as const) {
      const res = await fetch(`${base}${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
      expect(res.status, `${method} ${path}`).toBe(403);
    }
    expect(await emailQueue.isPaused()).toBe(false);
  });

  it('lets an account listed in ADMIN_EMAILS open the board, and tells the UI so', async () => {
    const cookie = await signup('admin-sec@test.local');
    expect((await fetch(`${base}/admin/queues/`, { headers: { cookie } })).status).toBe(200);
    const me = (await (await fetch(`${base}/api/auth/me`, { headers: { cookie } })).json()) as { isAdmin: boolean };
    expect(me.isAdmin).toBe(true);
  });

  it('reports isAdmin=false to ordinary users', async () => {
    const cookie = await signup(`user3-${tag}@test.local`);
    const me = (await (await fetch(`${base}/api/auth/me`, { headers: { cookie } })).json()) as { isAdmin: boolean };
    expect(me.isAdmin).toBe(false);
  });
});

describe.skipIf(!reachable)('credential endpoints', () => {
  const post = (body: string) => fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });

  it('survive a hostile email in well under a second (regression for the quadratic regex)', async () => {
    const t0 = performance.now();
    const res = await post(JSON.stringify({ email: `a@${'.'.repeat(5000)},`, password: 'x' }));
    expect(res.status).toBe(400);
    expect(performance.now() - t0).toBeLessThan(500);
  });

  it('reject oversized bodies with 413 before parsing them', async () => {
    await clearLimiter();
    const res = await post(JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(50_000) }));
    expect(res.status).toBe(413);
  });

  it('throttle repeated attempts from one client (429 with Retry-After)', async () => {
    await clearLimiter();
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) statuses.push((await post(JSON.stringify({ email: 'nobody@test.local', password: 'wrongwrong' }))).status);
    expect(statuses.slice(0, 6)).toEqual([401, 401, 401, 401, 401, 401]);
    expect(statuses.slice(6)).toEqual([429, 429]);
    const blocked = await post(JSON.stringify({ email: 'nobody@test.local', password: 'wrongwrong' }));
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('answers unknown and known emails identically (no account enumeration through login)', async () => {
    await clearLimiter();
    const known = `known-${tag}@test.local`;
    await signup(known);
    await clearLimiter();
    const a = await post(JSON.stringify({ email: known, password: 'wrongwrong' }));
    const b = await post(JSON.stringify({ email: `ghost-${tag}@test.local`, password: 'wrongwrong' }));
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(await a.json()).toEqual(await b.json());
  });
});

describe.skipIf(!reachable)('response headers', () => {
  it('forbid framing and MIME sniffing', async () => {
    const res = await fetch(`${base}/health`);
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('x-powered-by')).toBeNull();
  });
});
