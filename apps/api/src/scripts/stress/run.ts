/**
 * End-to-end stress and requirements test.
 *
 *   npm run stress
 *
 * It boots an ISOLATED copy of the whole system (own Postgres database, Redis DB 1, Elasticsearch index,
 * API on :4100, two worker processes) so it never touches dev data or the dev worker. Time-scaled settings
 * (300 ms send interval, 60 emails/hour/sender) let hours of scheduling be exercised in minutes.
 * SMTP goes to a local sink so thousands of messages do not hammer Ethereal; the sink records what
 * actually crossed the wire, which is the ground truth for the duplicate / limit / spacing checks.
 */
import { spawn, execSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { Client as ElasticClient } from '@elastic/elasticsearch';
import { PrismaClient, type Sender } from '@prisma/client';
import { SMTPServer } from 'smtp-server';

// ---------------------------------------------------------------- configuration
const API_PORT = 4100;
const SMTP_PORT = 2525;
const SLACK_PORT = 4199;
const MIN_INTERVAL_MS = 300;
const LIMIT_PER_SENDER = 60;
const WORKER_CONCURRENCY = 8;
const WORKERS = 2;
const SENDERS = 4;
const USERS = 25;
const EMAILS_PER_USER = 50;
const WHALE_EMAILS = 1000;
const SLACK_USERS = 5;

const here = path.dirname(fileURLToPath(import.meta.url));
const apiDir = path.resolve(here, '../../..');
const repoRoot = path.resolve(apiDir, '../..');
const DEV_DB = process.env.DATABASE_URL ?? 'postgresql://reachinbox:reachinbox@localhost:5433/reachinbox';
const STRESS_DB_NAME = 'reachinbox_stress';
const STRESS_DB = DEV_DB.replace(/\/[^/?]+(\?|$)/, `/${STRESS_DB_NAME}$1`);
const STRESS_REDIS = 'redis://localhost:6379/1';
const STRESS_INDEX = 'emails_stress';
const APP_SECRET = 'stress-app-secret-0123456789abcdef';

const childEnv = {
  ...process.env,
  NODE_ENV: 'production', // plain JSON logs, no pretty transport
  DATABASE_URL: STRESS_DB,
  REDIS_URL: STRESS_REDIS,
  ELASTICSEARCH_INDEX: STRESS_INDEX,
  API_PORT: String(API_PORT),
  WEB_ORIGIN: 'http://localhost:5173',
  API_PUBLIC_URL: `http://localhost:${API_PORT}`,
  SESSION_SECRET: 'stress-session-secret-0123456789abcdef',
  APP_SECRET,
  MIN_SEND_INTERVAL_MS: String(MIN_INTERVAL_MS),
  MAX_EMAILS_PER_HOUR_PER_SENDER: String(LIMIT_PER_SENDER),
  WORKER_CONCURRENCY: String(WORKER_CONCURRENCY),
  MAX_ATTACHMENT_MB: '1',
} as NodeJS.ProcessEnv;

// ---------------------------------------------------------------- tiny test framework
interface Check {
  group: string;
  name: string;
  pass: boolean;
  detail: string;
}
const checks: Check[] = [];
let group = '';
const section = (name: string) => {
  group = name;
  console.log(`\n=== ${name}`);
};
function check(name: string, pass: boolean, detail = '') {
  checks.push({ group, name, pass, detail });
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}
const info = (msg: string) => console.log(`  ..    ${msg}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pct = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0;

// ---------------------------------------------------------------- SMTP sink (ground truth of what was delivered)
interface Delivery {
  emailId: string;
  to: string;
  senderUser: string;
  startedAt: number;
  at: number;
}
const deliveries: Delivery[] = [];
function startSmtpSink(): Promise<SMTPServer> {
  const server = new SMTPServer({
    authOptional: true,
    allowInsecureAuth: true,
    disabledCommands: ['STARTTLS'],
    logger: false,
    onAuth: (auth, _session, cb) => cb(null, { user: auth.username ?? '' }),
    onData(stream, session, cb) {
      const startedAt = Date.now();
      let data = '';
      stream.on('error', () => undefined);
      stream.on('data', (c: Buffer) => (data += c.toString('utf8')));
      stream.on('end', () => {
        // random 20-300 ms of "provider latency" so completion order is realistic and jittery
        setTimeout(() => {
          const id = /^Message-ID:\s*<([^@>\s]+)@/im.exec(data)?.[1] ?? '?';
          deliveries.push({
            emailId: id,
            to: session.envelope.rcptTo[0]?.address ?? '',
            senderUser: String((session as { user?: unknown }).user ?? ''),
            startedAt,
            at: Date.now(),
          });
          cb();
        }, 20 + Math.random() * 280);
      });
    },
  });
  // A SIGKILLed worker resets its sockets; that is expected here and must not crash the sink.
  server.on('error', () => undefined);
  return new Promise((resolve) => server.listen(SMTP_PORT, '127.0.0.1', () => resolve(server)));
}

// ---------------------------------------------------------------- Slack sink (a fake incoming webhook)
const slackHits: Array<{ userId: string; text: string }> = [];
function startSlackSink(): Promise<http.Server> {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const userId = req.url?.split('/').pop() ?? '';
      try {
        slackHits.push({ userId, text: String(JSON.parse(body).text ?? '') });
      } catch {
        /* ignore */
      }
      res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
    });
  });
  return new Promise((resolve) => server.listen(SLACK_PORT, '127.0.0.1', () => resolve(server)));
}

// ---------------------------------------------------------------- process management
const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stress-'));
const tsxCli = path.join(repoRoot, 'node_modules/tsx/dist/cli.mjs');
function spawnNode(name: string, entry: string): ChildProcess {
  const out = fs.openSync(path.join(logDir, `${name}.log`), 'a');
  return spawn(process.execPath, [tsxCli, entry], { cwd: apiDir, env: childEnv, stdio: ['ignore', out, out] });
}
async function waitFor(fn: () => Promise<boolean> | boolean, timeoutMs: number, everyMs = 500): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await Promise.resolve(fn()).catch(() => false)) return true;
    await sleep(everyMs);
  }
  return false;
}
const apiUp = () => fetch(`http://localhost:${API_PORT}/health`).then((r) => r.ok, () => false);

// ---------------------------------------------------------------- HTTP helpers
const BASE = `http://127.0.0.1:${API_PORT}`; // not "localhost": Node tries ::1 first on Windows and stalls
interface Session {
  cookie: string;
  email: string;
  id: string;
}
async function signup(n: number): Promise<Session> {
  const email = `stress${n}@example.com`;
  const res = await fetch(`${BASE}/api/auth/signup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: `Stress User ${n}`, email, password: 'password123' }),
  });
  if (res.status !== 201) throw new Error(`signup failed ${res.status}`);
  const cookie = (res.headers.getSetCookie()[0] ?? '').split(';')[0] ?? '';
  const body = (await res.json()) as { id: string };
  return { cookie, email, id: body.id };
}
async function api(s: Session | null, method: string, url: string, body?: unknown) {
  const t0 = performance.now();
  const res = await fetch(`${BASE}${url}`, {
    method,
    redirect: 'manual',
    headers: { ...(s ? { cookie: s.cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const ms = performance.now() - t0;
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not json */
  }
  return { status: res.status, json, ms, text, headers: res.headers };
}
async function postCampaign(s: Session, payload: object, files: Array<{ name: string; bytes: number; type: string }> = []) {
  const form = new FormData();
  form.set('payload', JSON.stringify(payload));
  for (const f of files) form.append('attachments', new Blob([new Uint8Array(f.bytes)], { type: f.type }), f.name);
  const t0 = performance.now();
  const res = await fetch(`${BASE}/api/campaigns`, { method: 'POST', headers: { cookie: s.cookie }, body: form });
  const ms = performance.now() - t0;
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* ignore */
  }
  return { status: res.status, json, ms };
}

// ================================================================= main
async function main() {
  const startedAt = Date.now();
  const adminDb = new PrismaClient({ datasources: { db: { url: DEV_DB } } });
  const redis = new Redis(STRESS_REDIS, { maxRetriesPerRequest: null });
  redis.on('error', () => undefined); // expected while the test restarts Redis
  const es = new ElasticClient({ node: process.env.ELASTICSEARCH_URL ?? 'http://localhost:9200' });
  const emailQueue = new Queue('email-send', { connection: new Redis(STRESS_REDIS, { maxRetriesPerRequest: null }) });
  const indexQueue = new Queue('search-index', { connection: new Redis(STRESS_REDIS, { maxRetriesPerRequest: null }) });
  let api0: ChildProcess | undefined;
  const workers: ChildProcess[] = [];
  let db!: PrismaClient;
  let smtp!: SMTPServer;
  let slack!: http.Server;

  try {
    // ---------------------------------------------------------- setup
    section('Setup (isolated environment)');
    await adminDb.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${STRESS_DB_NAME} WITH (FORCE)`);
    await adminDb.$executeRawUnsafe(`CREATE DATABASE ${STRESS_DB_NAME}`);
    execSync('npx prisma migrate deploy', { cwd: apiDir, env: childEnv, stdio: 'ignore' });
    db = new PrismaClient({ datasources: { db: { url: STRESS_DB } } });
    await redis.flushdb();
    await es.indices.delete({ index: STRESS_INDEX }, { ignore: [404] });
    smtp = await startSmtpSink();
    slack = await startSlackSink();

    const senders: Sender[] = [];
    for (let i = 1; i <= SENDERS; i++) {
      senders.push(
        await db.sender.create({
          data: { name: `Sink ${i}`, email: `sink${i}@stress.test`, smtpHost: '127.0.0.1', smtpPort: SMTP_PORT, smtpUser: `sink${i}@stress.test`, smtpPass: 'x' },
        }),
      );
    }
    api0 = spawnNode('api', 'src/server.ts');
    for (let i = 0; i < WORKERS; i++) workers.push(spawnNode(`worker${i}`, 'src/worker.ts'));
    check('API and workers boot', await waitFor(apiUp, 60_000), `logs in ${logDir}`);
    await sleep(3000);
    info(`config: ${SENDERS} senders, ${LIMIT_PER_SENDER}/hour/sender, ${MIN_INTERVAL_MS}ms interval, ${WORKERS} workers x concurrency ${WORKER_CONCURRENCY}`);

    // ---------------------------------------------------------- 1. security & validation
    section('1. Auth, isolation and input validation');
    const anon = await Promise.all(
      ['/api/emails', '/api/emails/counts', '/api/senders', '/api/config', '/api/auth/me'].map((u) => api(null, 'GET', u)),
    );
    check('every API route rejects anonymous callers with 401', anon.every((r) => r.status === 401), anon.map((r) => r.status).join(','));
    check('anonymous POST /api/campaigns is rejected', (await postCampaign({ cookie: '', email: '', id: '' }, {})).status === 401);
    const board = await api(null, 'GET', '/admin/queues/');
    check('Bull Board requires login (redirects anonymous users)', board.status === 302, `status ${board.status}`);

    // ---------------------------------------------------------- 2. concurrent ingest
    section(`2. Ingest: ${USERS} users x ${EMAILS_PER_USER} emails + one ${WHALE_EMAILS}-recipient batch, all at the same instant`);
    const t0 = Date.now();
    const sessions = await Promise.all(Array.from({ length: USERS }, (_, i) => signup(i)));
    info(`${USERS} concurrent sign-ups in ${Date.now() - t0} ms`);

    // Slack connected for the first SLACK_USERS users, pointing at the local webhook sink.
    process.env.APP_SECRET = APP_SECRET;
    process.env.DATABASE_URL = STRESS_DB;
    process.env.SESSION_SECRET = 'stress-session-secret-0123456789abcdef';
    const { encrypt } = await import('../../lib/crypto');
    for (const s of sessions.slice(0, SLACK_USERS)) {
      await db.slackIntegration.create({ data: { userId: s.id, teamName: 'Stress', channel: '#stress', webhookUrl: encrypt(`http://127.0.0.1:${SLACK_PORT}/hook/${s.id}`) } });
    }

    const ingestStart = Date.now();
    const uniqueRecipients = new Set<string>();
    const ingest = await Promise.all([
      ...sessions.map((s, i) => {
        const recipients = Array.from({ length: EMAILS_PER_USER }, (_, k) => `u${i}-r${k}@stress.test`);
        recipients.forEach((r) => uniqueRecipients.add(r));
        return postCampaign(s, {
          senderId: senders[i % SENDERS]!.id,
          subject: `Stress batch ${i}`,
          bodyHtml: `<p>Hello from user ${i}</p>`,
          recipients,
          delaySeconds: MIN_INTERVAL_MS / 1000,
          hourlyLimit: EMAILS_PER_USER,
        });
      }),
      (() => {
        const recipients = Array.from({ length: WHALE_EMAILS }, (_, k) => `whale-r${k}@stress.test`);
        recipients.forEach((r) => uniqueRecipients.add(r));
        return postCampaign(sessions[0]!, {
          senderId: senders[0]!.id,
          subject: 'Stress whale',
          bodyHtml: '<p>One thousand at once</p>',
          recipients,
          delaySeconds: MIN_INTERVAL_MS / 1000,
          hourlyLimit: LIMIT_PER_SENDER,
        });
      })(),
    ]);
    const TOTAL = USERS * EMAILS_PER_USER + WHALE_EMAILS;
    const ingestMs = ingest.map((r) => r.ms).sort((a, b) => a - b);
    check('all 26 concurrent scheduling requests succeed (201)', ingest.every((r) => r.status === 201), ingest.filter((r) => r.status !== 201).map((r) => r.status).join(',') || 'all 201');
    check(`${TOTAL} email rows persisted`, (await db.email.count()) === TOTAL, `${await db.email.count()} rows`);
    check('the 1000-recipient request is fast', ingest[ingest.length - 1]!.ms < 5000, `${Math.round(ingest[ingest.length - 1]!.ms)} ms; p50 ${Math.round(pct(ingestMs, 50))} ms, p95 ${Math.round(pct(ingestMs, 95))} ms`);
    const jobCounts = await emailQueue.getJobCounts('delayed', 'waiting', 'active', 'completed');
    check('one BullMQ job per email (no job missing at enqueue)', (jobCounts.delayed ?? 0) + (jobCounts.waiting ?? 0) + (jobCounts.active ?? 0) + (jobCounts.completed ?? 0) >= TOTAL, JSON.stringify(jobCounts));

    // ---------------------------------------------------------- 3. processing under load, with API polling and a worker crash
    section('3. Processing under load (25 pollers, one worker hard-killed mid-run)');
    const latencies: number[] = [];
    let pollErrors = 0;
    let polling = true;
    const pollers = sessions.map(async (s) => {
      while (polling) {
        for (const url of ['/api/emails?tab=scheduled&pageSize=25', '/api/emails/counts', '/api/emails?tab=sent&pageSize=25']) {
          const r = await api(s, 'GET', url);
          latencies.push(r.ms);
          if (r.status !== 200) pollErrors++;
        }
        await sleep(1000);
      }
    });

    await sleep(8000);
    const victim = workers[1]!;
    victim.kill('SIGKILL');
    info('worker 2 SIGKILLed mid-run (no graceful shutdown)');
    await sleep(3000);
    workers[1] = spawnNode('worker1b', 'src/worker.ts');
    info('worker 2 restarted');

    const quiet = async () => {
      const [a, b] = await Promise.all([emailQueue.getJobCounts('active', 'waiting', 'prioritized'), indexQueue.getJobCounts('active', 'waiting')]);
      return (a.active ?? 0) + (a.waiting ?? 0) + (a.prioritized ?? 0) + (b.active ?? 0) + (b.waiting ?? 0) === 0;
    };
    let calm = 0;
    const settled = await waitFor(async () => (calm = (await quiet()) ? calm + 1 : 0) >= 3, 240_000, 2000);
    polling = false;
    await Promise.all(pollers);
    check('queues drain (nothing stuck active/waiting)', settled, settled ? `${((Date.now() - ingestStart) / 1000).toFixed(0)} s after ingest` : 'timed out');

    // Stalled-job recovery after the SIGKILL needs lock expiry + a stall check, so give it time to surface.
    await waitFor(async () => (await db.email.count({ where: { status: 'SENDING' } })) === 0, 90_000, 2000);

    // ---------------------------------------------------------- 4. correctness invariants
    section('4. Correctness invariants');
    const rows = await db.email.findMany({ select: { id: true, senderId: true, userId: true, status: true, scheduledAt: true, sentAt: true, deferrals: true, lastError: true, toEmail: true } });
    const byStatus = rows.reduce<Record<string, number>>((m, r) => ((m[r.status] = (m[r.status] ?? 0) + 1), m), {});
    info(`DB states: ${JSON.stringify(byStatus)}`);
    check(`no email lost: ${TOTAL} rows, all in a known state`, rows.length === TOTAL && rows.every((r) => ['SCHEDULED', 'SENT', 'FAILED'].includes(r.status)), JSON.stringify(byStatus));
    check('nothing left in SENDING (no stuck row)', (byStatus.SENDING ?? 0) === 0, `${byStatus.SENDING ?? 0} stuck`);

    const idCounts = new Map<string, number>();
    deliveries.forEach((d) => idCounts.set(d.emailId, (idCounts.get(d.emailId) ?? 0) + 1));
    const dupes = [...idCounts.values()].filter((n) => n > 1).length;
    check('NO email delivered twice (SMTP sink, by Message-ID)', dupes === 0, `${deliveries.length} deliveries, ${idCounts.size} unique, ${dupes} duplicated`);
    const toCounts = new Map<string, number>();
    deliveries.forEach((d) => toCounts.set(d.to, (toCounts.get(d.to) ?? 0) + 1));
    check('no recipient received the same batch email twice', [...toCounts.values()].every((n) => n === 1), 'recipient addresses are unique per test');

    const sentRows = rows.filter((r) => r.status === 'SENT');
    const deliveredIds = new Set(idCounts.keys());
    check('every SENT row has a real delivery at the sink', sentRows.every((r) => deliveredIds.has(r.id)), `${sentRows.length} SENT`);
    const failed = rows.filter((r) => r.status === 'FAILED');
    const nonInterrupted = failed.filter((r) => !/Interrupted/i.test(r.lastError ?? ''));
    check('only crash-interrupted sends are FAILED, bounded by the killed worker concurrency', nonInterrupted.length === 0 && failed.length <= WORKER_CONCURRENCY, `${failed.length} failed, ${nonInterrupted.length} for other reasons`);

    const hourOf = (t: number) => new Date(t).toISOString().slice(0, 13);
    const perSenderHour = new Map<string, number>();
    for (const d of deliveries) perSenderHour.set(`${d.senderUser}|${hourOf(d.startedAt)}`, (perSenderHour.get(`${d.senderUser}|${hourOf(d.startedAt)}`) ?? 0) + 1);
    const worstHour = Math.max(0, ...perSenderHour.values());
    check(`hourly limit respected: max ${LIMIT_PER_SENDER} per sender per clock hour`, worstHour <= LIMIT_PER_SENDER, `worst sender-hour = ${worstHour} (${[...perSenderHour.entries()].map(([k, v]) => `${k.split('@')[0]}@${k.split('|')[1]?.slice(11)}h:${v}`).join(' ')})`);
    const counters = await redis.keys('rl:sender:*');
    const counterVals = await Promise.all(counters.map((k) => redis.get(k)));
    check('Redis hourly counters never exceed the limit', counterVals.every((v) => Number(v) <= LIMIT_PER_SENDER), `max ${Math.max(0, ...counterVals.map(Number))}`);

    // Spacing: per sender, no two sends closer than the minimum interval.
    for (const label of ['SMTP start', 'completion (Email.sentAt)'] as const) {
      const minGaps: number[] = [];
      for (const sender of senders) {
        const times =
          label === 'SMTP start'
            ? deliveries.filter((d) => d.senderUser === sender.smtpUser).map((d) => d.startedAt)
            : sentRows.filter((r) => r.senderId === sender.id && r.sentAt).map((r) => r.sentAt!.getTime());
        times.sort((a, b) => a - b);
        for (let i = 1; i < times.length; i++) minGaps.push(times[i]! - times[i - 1]!);
      }
      const smallest = Math.min(...minGaps);
      const tooClose = minGaps.filter((g) => g < MIN_INTERVAL_MS - 5).length;
      check(`min ${MIN_INTERVAL_MS} ms between two sends of one sender, by ${label}`, tooClose === 0, `smallest gap ${Math.round(smallest)} ms, ${tooClose} of ${minGaps.length} gaps too close`);
    }

    // Deferral: bounced emails were rescheduled into future hours, never dropped.
    const deferred = rows.filter((r) => r.deferrals > 0);
    const scheduled = rows.filter((r) => r.status === 'SCHEDULED');
    check('overflow was deferred, not dropped', deferred.length > 0 && scheduled.length > 0, `${deferred.length} rows deferred, ${scheduled.length} waiting for a future window`);
    const now = Date.now();
    check('every waiting email is scheduled in the future', scheduled.every((r) => r.scheduledAt.getTime() > now - 5000), `earliest ${new Date(Math.min(...scheduled.map((r) => r.scheduledAt.getTime()))).toISOString()}`);
    const jobsLeft = await emailQueue.getJobCounts('delayed');
    check('a delayed BullMQ job exists for every waiting email', (jobsLeft.delayed ?? 0) === scheduled.length, `${jobsLeft.delayed} delayed jobs vs ${scheduled.length} SCHEDULED rows`);

    // ---------------------------------------------------------- 5. Slack
    section('5. Slack alerts on rate-limit hits');
    const hitsByUser = new Map<string, number>();
    slackHits.forEach((h) => hitsByUser.set(h.userId, (hitsByUser.get(h.userId) ?? 0) + 1));
    const slackIds = new Set(sessions.slice(0, SLACK_USERS).map((s) => s.id));
    check('users with Slack connected received a real HTTP alert', [...slackIds].every((id) => (hitsByUser.get(id) ?? 0) >= 1), `${slackHits.length} alerts for ${hitsByUser.size} users`);
    check('users without Slack triggered no alert (and nothing crashed)', [...hitsByUser.keys()].every((id) => slackIds.has(id)));
    const hours = new Set(deliveries.map((d) => hourOf(d.startedAt))).size + 1;
    check('alerts are de-duplicated: at most one per sender per hour per user', [...hitsByUser.values()].every((n) => n <= SENDERS * hours), `max ${Math.max(0, ...hitsByUser.values())} per user for ${deferred.length} bounced emails`);
    check('alert text names the limit', slackHits.every((h) => h.text.includes(`hourly limit of ${LIMIT_PER_SENDER}`)), slackHits[0]?.text.split('\n')[0] ?? 'no alerts');

    // ---------------------------------------------------------- 6. dashboard API / isolation / search
    section('6. Dashboard API: counts, isolation, search');
    const u1 = sessions[1]!;
    const u2 = sessions[2]!;
    const c1 = await api(u1, 'GET', '/api/emails/counts');
    const dbU1Sched = await db.email.count({ where: { userId: u1.id, status: { in: ['SCHEDULED', 'SENDING'] } } });
    const dbU1Sent = await db.email.count({ where: { userId: u1.id, status: { in: ['SENT', 'FAILED'] } } });
    check('dashboard counts equal the database counts', c1.json.scheduled === dbU1Sched && c1.json.sent === dbU1Sent, `API ${JSON.stringify(c1.json)} vs DB ${dbU1Sched}/${dbU1Sent}`);
    check('Scheduled + Sent per user equals what that user scheduled', c1.json.scheduled + c1.json.sent === EMAILS_PER_USER, `${c1.json.scheduled}+${c1.json.sent}`);
    const foreign = await db.email.findFirst({ where: { userId: u2.id } });
    const peek = await api(u1, 'GET', `/api/emails/${foreign!.id}`);
    check("a user cannot read another user's email (404)", peek.status === 404, `status ${peek.status}`);
    const poke = await api(u1, 'PATCH', `/api/emails/${foreign!.id}`, { starred: true });
    const del = await api(u1, 'DELETE', `/api/emails/${foreign!.id}`);
    check("a user cannot modify or cancel another user's email", poke.status === 404 && del.status === 404, `${poke.status}/${del.status}`);
    const all1 = await api(u1, 'GET', '/api/emails?tab=scheduled&pageSize=100');
    check("list endpoint returns only the caller's emails", all1.json.items.every((e: any) => e.subject === 'Stress batch 1'), `${all1.json.total} rows`);

    // Wait for Elasticsearch to catch up, then check index parity and searches.
    await es.indices.refresh({ index: STRESS_INDEX }).catch(() => undefined);
    const indexed = await waitFor(async () => {
      await es.indices.refresh({ index: STRESS_INDEX });
      return (await es.count({ index: STRESS_INDEX })).count === TOTAL;
    }, 60_000, 2000);
    const docCount = (await es.count({ index: STRESS_INDEX })).count;
    check(`Elasticsearch holds every email (${TOTAL})`, indexed, `${docCount} docs`);
    const needle = `u3-r7@stress.test`;
    const s1 = await api(sessions[3]!, 'GET', `/api/emails?tab=scheduled&q=${encodeURIComponent(needle)}`);
    const s1b = await api(sessions[3]!, 'GET', `/api/emails?tab=sent&q=${encodeURIComponent(needle)}`);
    const own = [...s1.json.items, ...s1b.json.items];
    check('searching a full address finds exactly that one email (precision)', own.length === 1 && own[0].toEmail === needle, `${own.length} hits, ${Math.round(s1.ms)} ms`);
    const leak = await api(sessions[4]!, 'GET', `/api/emails?tab=scheduled&q=${encodeURIComponent(needle)}`);
    const leakSent = await api(sessions[4]!, 'GET', `/api/emails?tab=sent&q=${encodeURIComponent(needle)}`);
    check("search never returns another user's emails", leak.json.total + leakSent.json.total === 0, `${leak.json.total + leakSent.json.total} hits for a recipient that belongs to another user`);
    const broad = await api(sessions[4]!, 'GET', '/api/emails?tab=scheduled&q=stress.test&pageSize=100');
    check("a broad search only ever returns the caller's own emails", broad.json.items.every((e: any) => e.subject === 'Stress batch 4'), `${broad.json.total} hits, all own`);
    const subj = await api(sessions[5]!, 'GET', '/api/emails?tab=scheduled&q=Stress+batch+5&pageSize=100');
    const subj2 = await api(sessions[5]!, 'GET', '/api/emails?tab=sent&q=Stress+batch+5&pageSize=100');
    check('subject search returns the whole batch', subj.json.total + subj2.json.total === EMAILS_PER_USER, `${subj.json.total + subj2.json.total}/${EMAILS_PER_USER}`);

    // ---------------------------------------------------------- 7. API latency under load
    section('7. API latency while the system was saturated');
    latencies.sort((a, b) => a - b);
    check('no failed dashboard requests during the run', pollErrors === 0, `${pollErrors} errors of ${latencies.length} requests`);
    check('dashboard p95 latency under 1 s while workers were saturated', pct(latencies, 95) < 1000, `p50 ${Math.round(pct(latencies, 50))} ms, p95 ${Math.round(pct(latencies, 95))} ms, p99 ${Math.round(pct(latencies, 99))} ms, max ${Math.round(latencies[latencies.length - 1] ?? 0)} ms`);

    // ---------------------------------------------------------- 8. input limits & hostile input
    section('8. Validation limits and hostile input');
    const sid = senders[0]!.id;
    const base = { senderId: sid, subject: 'x', bodyHtml: '<p>x</p>', delaySeconds: 1, hourlyLimit: 10 };
    const tooMany = await postCampaign(u1, { ...base, recipients: Array.from({ length: 5001 }, (_, i) => `v${i}@stress.test`) });
    check('5001 recipients is rejected (400)', tooMany.status === 400, `status ${tooMany.status}`);
    const bad = await postCampaign(u1, { ...base, recipients: ['not-an-email'] });
    check('invalid recipient address is rejected (400)', bad.status === 400);
    const empty = await postCampaign(u1, { ...base, recipients: [] });
    check('empty recipient list is rejected (400)', empty.status === 400);
    const noBody = await postCampaign(u1, { ...base, bodyHtml: '<p></p>', recipients: ['a@stress.test'] });
    check('empty message body is rejected (400)', noBody.status === 400, `status ${noBody.status}`);
    const huge = await postCampaign(u1, { ...base, recipients: ['a@stress.test'] }, [{ name: 'big.bin', bytes: 2 * 1024 * 1024, type: 'application/octet-stream' }]);
    check('attachment over the size limit is rejected (413)', huge.status === 413, `status ${huge.status}`);
    const overLimit = await postCampaign(u1, { ...base, recipients: ['limit@stress.test'], hourlyLimit: 100000 });
    const cap = await db.campaign.findFirst({ where: { id: overLimit.json?.campaignId } });
    check('compose hourly limit above the server ceiling is capped, not trusted', overLimit.status === 201 && cap?.hourlyLimit === LIMIT_PER_SENDER, `stored ${cap?.hourlyLimit}`);
    const fastDelay = await postCampaign(u1, { ...base, recipients: ['fast@stress.test'], delaySeconds: 0 });
    const fastCampaign = await db.campaign.findFirst({ where: { id: fastDelay.json?.campaignId } });
    check('delay below the minimum interval is raised to it', fastCampaign?.delayMs === MIN_INTERVAL_MS, `stored ${fastCampaign?.delayMs} ms`);
    const dupRecipients = await postCampaign(u1, { ...base, recipients: ['dup@stress.test', 'DUP@stress.test', 'dup@stress.test'] });
    check('duplicate recipients in one batch collapse to one email', dupRecipients.json?.count === 1, `count ${dupRecipients.json?.count}`);
    const xss = await postCampaign(u1, { ...base, recipients: ['xss@stress.test'], bodyHtml: '<p onclick="x()">hi<script>alert(1)</script><img src=x onerror=alert(1)></p>' });
    const xssRow = await db.campaign.findFirst({ where: { id: xss.json?.campaignId } });
    check('script, event handlers and images are stripped from stored bodies', !!xssRow && !/<script|onclick|onerror|<img/i.test(xssRow.bodyHtml), xssRow?.bodyHtml.slice(0, 40) ?? '');
    const cancelTarget = await db.email.findFirst({ where: { userId: u1.id, status: 'SCHEDULED' } });
    if (cancelTarget) {
      const cancelled = await api(u1, 'DELETE', `/api/emails/${cancelTarget.id}`);
      const after = await db.email.findUnique({ where: { id: cancelTarget.id } });
      const job = await emailQueue.getJob(cancelTarget.id);
      check('cancelling a scheduled email removes its job and marks it CANCELLED', cancelled.status === 204 && after?.status === 'CANCELLED' && !job, `status ${cancelled.status}, ${after?.status}, job ${job ? 'still there' : 'removed'}`);
    }

    // ---------------------------------------------------------- 9. restart persistence at scale
    section('9. Restart persistence with thousands of scheduled emails');
    const before = await db.email.count({ where: { status: 'SCHEDULED' } });
    const beforeSent = await db.email.count({ where: { status: 'SENT' } });
    for (const p of [api0, ...workers]) p?.kill('SIGKILL');
    await sleep(1500);
    api0 = spawnNode('api2', 'src/server.ts');
    workers.length = 0;
    for (let i = 0; i < WORKERS; i++) workers.push(spawnNode(`worker${i}c`, 'src/worker.ts'));
    check('API and workers come back after a hard kill of everything', await waitFor(apiUp, 60_000));
    await sleep(8000); // workers reconcile on boot
    const afterDelayed = (await emailQueue.getJobCounts('delayed')).delayed ?? 0;
    const afterScheduled = await db.email.count({ where: { status: 'SCHEDULED' } });
    check('all scheduled emails are still scheduled after the restart', afterScheduled === before, `${afterScheduled}/${before}`);
    check('a delayed job exists for every scheduled email after the restart', afterDelayed === afterScheduled, `${afterDelayed} jobs vs ${afterScheduled} rows`);
    check('nothing was re-sent by the restart', (await db.email.count({ where: { status: 'SENT' } })) === beforeSent && new Set(deliveries.map((d) => d.emailId)).size === deliveries.length, `${deliveries.length} total deliveries, all unique`);

    // Remove one job and re-run reconciliation: the missing job must be recreated.
    const victimRow = await db.email.findFirst({ where: { status: 'SCHEDULED' } });
    if (victimRow) {
      await emailQueue.remove(victimRow.id);
      const gone = !(await emailQueue.getJob(victimRow.id));
      const w = spawnNode('worker-heal', 'src/worker.ts');
      workers.push(w);
      const healed = await waitFor(async () => !!(await emailQueue.getJob(victimRow.id)), 30_000, 1000);
      check('a missing job (API died between commit and enqueue) is recreated by the reconciler', gone && healed);
    }

    // Redis restart: AOF persistence.
    const redisBefore = (await emailQueue.getJobCounts('delayed')).delayed ?? 0;
    execSync('docker compose restart redis', { cwd: repoRoot, stdio: 'ignore' });
    const redisBack = await waitFor(async () => (await redis.ping()) === 'PONG', 60_000, 1000);
    await sleep(3000);
    const redisAfter = (await emailQueue.getJobCounts('delayed')).delayed ?? 0;
    check('delayed jobs survive a Redis restart (AOF)', redisBack && redisAfter >= redisBefore - 1, `${redisAfter} delayed jobs after vs ${redisBefore} before`);

    // ---------------------------------------------------------- report
    const failedChecks = checks.filter((c) => !c.pass);
    console.log(`\n==== ${checks.length - failedChecks.length}/${checks.length} checks passed in ${((Date.now() - startedAt) / 1000).toFixed(0)} s ====`);
    for (const f of failedChecks) console.log(`  FAILED: [${f.group}] ${f.name}  (${f.detail})`);
    fs.writeFileSync(path.join(logDir, 'report.json'), JSON.stringify({ checks, total: TOTAL, deliveries: deliveries.length }, null, 2));
    console.log(`\nlogs + report.json: ${logDir}`);
    process.exitCode = failedChecks.length ? 1 : 0;
  } finally {
    for (const p of [api0, ...workers]) p?.kill('SIGKILL');
    smtp?.close();
    slack?.close();
    await Promise.allSettled([emailQueue.close(), indexQueue.close(), redis.quit(), db?.$disconnect(), adminDb.$disconnect()]);
    process.exit(process.exitCode ?? 0);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
