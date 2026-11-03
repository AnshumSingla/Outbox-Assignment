# Email Job Scheduler

A production-style email scheduler and dashboard, built for the ReachInbox / Outbox Labs hiring assignment.

Users log in (Google or email/password), compose an email with a recipient list, and schedule it. A BullMQ + Redis scheduler sends each email at its planned time through Ethereal (fake SMTP), with per-sender throttling, hourly limits, idempotent sends and restart safety. A React dashboard shows what is scheduled and what has been sent, and a live Bull Board shows the queue.

**No cron anywhere.** Every send is a BullMQ delayed job, not `node-cron`, `agenda` or OS cron.

| Layer | Choice |
|---|---|
| Backend | Node 20+, TypeScript, Express 5 |
| Queue | BullMQ on Redis (AOF persistence enabled) |
| Database | PostgreSQL 16 via Prisma |
| Search | Elasticsearch 8 (indexes scheduled and sent emails) |
| SMTP | Ethereal Email (multiple sender mailboxes) |
| Frontend | React 18, Vite, TypeScript, Tailwind CSS 4, TanStack Query, TipTap |
| Auth | Google OAuth (authorization-code flow) and email/password; sessions in Redis |
| Alerts | Slack OAuth incoming webhook |
| Tests | Vitest unit and integration tests |

---

## Repository layout

```
apps/api         Express API, BullMQ worker, Prisma schema, Lua rate limiter
apps/web         React dashboard
packages/shared  Zod schemas, DTO types and the slot planner used by both sides
docker-compose.yml   Postgres, Redis (AOF) and Elasticsearch
```

---

## Run it

### 1. Prerequisites

Node.js 20+, Docker Desktop, and (only for the Slack demo) [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) or ngrok.

### 2. Infrastructure, dependencies, database

```bash
docker compose up -d          # Postgres :5433, Redis :6379, Elasticsearch :9200
npm install
cp .env.example apps/api/.env # then edit it (see "Environment variables")
npm run db:migrate            # creates the tables
npm run db:seed               # creates the Ethereal sender mailboxes
```

Postgres is published on **5433** (not 5432) so it never clashes with a local Postgres.

### 3. Start the three processes (three terminals)

```bash
npm run dev:api      # Express API on http://localhost:4000, queue board at /admin/queues
npm run dev:worker   # BullMQ worker (run several of these to scale out)
npm run dev:web      # React app on http://localhost:5173
```

Open http://localhost:5173. The worker is a separate process on purpose: you can stop and restart it on its own, and run more than one.

### 4. Ethereal Email (fake SMTP)

Nothing to sign up for by hand. `npm run db:seed` calls `nodemailer.createTestAccount()` until `SENDER_COUNT` mailboxes exist and stores their SMTP credentials in the `Sender` table. They appear in the **From** dropdown. Nothing is delivered to real inboxes: open any sent email in the dashboard and click **View delivered message** to see it on ethereal.email.

### 5. Environment variables (`apps/api/.env`)

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | local compose DB | Postgres connection string |
| `REDIS_URL` | `redis://localhost:6379` | BullMQ, rate-limit counters, sessions |
| `ELASTICSEARCH_URL` | `http://localhost:9200` | Search |
| `WEB_ORIGIN` | `http://localhost:5173` | Where OAuth callbacks send the browser back to |
| `API_PUBLIC_URL` | `http://localhost:4000` | Public HTTPS URL of the API (tunnel URL for Slack) |
| `SESSION_SECRET`, `APP_SECRET` | none | 32+ random chars. `APP_SECRET` encrypts Slack webhook URLs at rest |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | none | Google OAuth web client |
| `SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET` | none | Slack app (`incoming-webhook` scope) |
| `WORKER_CONCURRENCY` | `5` | Parallel jobs per worker process |
| `MIN_SEND_INTERVAL_MS` | `2000` | **Minimum delay between two sends from the same sender** |
| `MAX_EMAILS_PER_HOUR_PER_SENDER` | `50` | **Hourly limit per sender** |
| `SENDER_COUNT` | `3` | Ethereal mailboxes created by the seed |
| `MAX_ATTACHMENT_MB` | `5` | Per-file attachment limit |
| `ADMIN_EMAILS` | empty | Comma separated emails allowed to open the queue dashboard. **Empty means nobody can** |
| `MAX_PENDING_EMAILS_PER_USER` | `20000` | Emails one account may have waiting at once |
| `MAX_UPLOAD_MB_PER_USER` | `200` | Total attachment storage per account |
| `AUTH_RATE_LIMIT_PER_MINUTE` | `30` | Sign-up / login attempts per minute per client IP |

Generate secrets with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.

**Google OAuth.** Google Cloud Console, then APIs & Services, then OAuth consent screen (External), then create an OAuth client of type *Web application*. Authorized JavaScript origin `http://localhost:5173`, redirect URI `http://localhost:4000/api/auth/google/callback`. Only the basic `openid email profile` scopes are used, so no app verification is needed. While the app is in *Testing* mode, add the accounts that will log in under *Test users*, or click *Publish app*.

**Slack.** api.slack.com/apps, then create an app, enable *Incoming Webhooks*, add the bot scope `incoming-webhook`, and add the redirect URL `https://<your-tunnel>/api/integrations/slack/callback`. Slack only accepts HTTPS redirects, so run a tunnel to the API and put its URL in `API_PUBLIC_URL`:

```bash
cloudflared tunnel --url http://localhost:4000
```

Then in the dashboard open the account menu and click **Connect Slack**.

### 6. Useful commands

```bash
npm test                 # unit + integration tests (needs docker compose up)
npm run typecheck        # tsc for every workspace
npm run reset:demo       # wipe queues, emails, campaigns, counters and the search index (keeps senders)
npm run demo:ratelimit -- you@example.com   # two overlapping batches from one sender: overflow is deferred and Slack is alerted
npm run reindex          # rebuild the Elasticsearch index from Postgres
```

---

## Architecture

```
 Browser (React) ──► API (Express) ──► Postgres        source of truth (emails, campaigns, users)
                        │   ▲              ▲
                        │   │              │ claim / record result
                        ▼   │              │
                      Redis ◄──────────► Worker(s) ──► Ethereal SMTP
              BullMQ delayed jobs,         │
              rate counters, sessions      ├──► Slack webhook (rate-limit alert)
                                           └──► Elasticsearch (index projection)
```

Postgres holds the truth. Redis holds the timing (one delayed job per email). Elasticsearch is a rebuildable projection.

### How scheduling works

`POST /api/campaigns` (compose form):

1. The request is validated with the shared Zod schema. The hourly limit is clamped to `MAX_EMAILS_PER_HOUR_PER_SENDER` and the delay to at least `MIN_SEND_INTERVAL_MS`.
2. `planSlots()` (pure function in `packages/shared`) gives every recipient a send time:
   `startAt + floor(i / hourlyLimit) hours + (i mod hourlyLimit) * delay`.
   The browser runs the same function to preview "first at / last at" before you press Send.
3. The campaign and all email rows are written in **one database transaction**.
4. **After the commit**, one BullMQ delayed job per email is added with `jobId = emailId` (`addBulk`, 500 at a time).

A worker picks each job up when its delay expires, sends via the sender's pooled SMTP transport, and records `SENT` or `FAILED`.

### How persistence on restart is handled

- Delayed jobs live in Redis sorted sets. Redis runs with `appendonly yes`, so they survive a Redis restart too, not only a Node restart.
- Nothing important is in process memory. Stop the API and worker, start them again: BullMQ delivers the same delayed jobs at their original times.
- **Gap between commit and enqueue.** If the API dies after step 3 and before step 4, rows exist without jobs. When a worker starts, `reconcile()` (runs once at boot, it is not a timer) re-adds a job for every `SCHEDULED` row. Adding a job with an existing `jobId` is a no-op, so this is safe to run from several workers at once.
- **Crash mid-send.** A row stuck in `SENDING` for more than 2 minutes cannot be proven undelivered, so it is marked `FAILED ("interrupted")` rather than re-sent. See trade-offs.
- Workers handle `SIGTERM`/`SIGINT` by finishing active jobs before exiting.

### Idempotency: an email is never sent twice

Three independent guards, in the order the worker applies them:

1. **Unique job id.** `jobId = emailId`, so enqueueing the same email twice creates one job.
2. **Status check.** The processor does nothing unless the row is `SCHEDULED` (covers redelivered, cancelled and already-sent emails).
3. **Atomic claim.** `UPDATE email SET status='SENDING' WHERE id=$1 AND status='SCHEDULED'`. Only one worker can win; the other sees 0 rows and skips. There is also a `UNIQUE (campaignId, toEmail)` constraint so a batch cannot contain a recipient twice.

A test runs the same job in two workers at once and asserts the SMTP send happens exactly once.

### How rate limiting and concurrency are implemented

**Concurrency.** `new Worker(..., { concurrency: WORKER_CONCURRENCY })`, configurable per process. Scale out by starting more worker processes; they share state only through Redis and Postgres.

**Minimum delay between sends and hourly limits** share one atomic **Redis Lua script** (`apps/api/src/scheduler/rateLimiter.ts`). Because Redis runs a script to completion before anything else, ten parallel jobs, or ten worker instances, can never all read "49/50" and all send. The script:

1. Checks the sender's counter `rl:sender:{id}:{yyyymmddhh}` against `MAX_EMAILS_PER_HOUR_PER_SENDER`.
2. Checks the batch counter `rl:campaign:{id}:{yyyymmddhh}` against the **Hourly limit** typed in the compose form (the form can only lower the sender ceiling, never raise it).
3. Checks the per-sender throttle key (`SET ... PX MIN_SEND_INTERVAL_MS`). If another send happened less than the minimum delay ago, the job is re-delayed by the remaining time plus a small jitter.
4. Otherwise increments both counters and arms the throttle, atomically.

Chosen delay: **minimum 2 seconds between sends from the same sender** (`MIN_SEND_INTERVAL_MS=2000`). The throttle is implemented in the Redis script rather than BullMQ's `limiter` because BullMQ's limiter is queue-wide, while this limit must be per sender.

**When the hourly limit is hit** the job is **not dropped and not failed**. It takes the next number from a Redis counter for the next hour window and is rescheduled with `job.moveToDelayed()`:

```
slot = nextHourStart + floor(rank / limit) hours + (rank mod limit) * minInterval
```

Bounced jobs are therefore re-laid in the order they bounced, `limit` per hour, starting at the next hour, never all piled onto one instant. `Email.scheduledAt` and `deferrals` are updated so the dashboard shows the new time.

**Slack.** On the first limit hit per sender per hour, the worker looks up the user's Slack integration and POSTs to their webhook. It is a real HTTP call, de-duplicated with `SET NX` so 500 bounced jobs produce one message. If the user has not connected Slack it is silently skipped (no error). Connecting later works without a redeploy because the integration is looked up on every alert. If Slack reports the webhook as revoked, the integration row is removed.

### Behaviour under load (1000+ emails at the same time)

Verified live with `MAX_EMAILS_PER_HOUR_PER_SENDER=5`:

- **1000 recipients in one batch**: accepted in about 1.4 s (one transaction plus two `addBulk` round trips). The planner spreads them 5 per hour across 200 hour windows, so nothing is ever scheduled over the limit in the first place. Bull Board showed 1000 delayed jobs.
- **Two batches from the same sender at the same moment** (10 emails against a limit of 5): 5 were sent, the other 5 were moved to 00:00:00, 00:00:02, 00:00:04 ... in the next hour with `deferrals = 1`. None dropped.
- Different senders send in parallel; the same sender is spaced at least `MIN_SEND_INTERVAL_MS` apart.

### Search

Every state change enqueues a `search-index` job whose processor reads the **current** Postgres row and upserts the Elasticsearch document, so indexing is idempotent and converges even if jobs run out of order. The dashboard search box is full-text (recipient, subject, body) with fuzziness plus filters (status, sender, date range, starred, archived). If Elasticsearch is down, the API falls back to a database `ILIKE` search so the UI keeps working. `npm run reindex` rebuilds the index from Postgres.

### Queue visibility

Bull Board at **http://localhost:4000/admin/queues** (operator-only: log in with an account whose email is in `ADMIN_EMAILS`; the link appears in the account menu for those accounts) shows delayed, active, completed and failed counts and every job, live, for both queues.

---

## Features implemented

### Backend

| Area | What |
|---|---|
| Scheduler | Bulk scheduling API, deterministic slot planner, BullMQ delayed jobs, no cron |
| Persistence | Postgres source of truth, Redis AOF, boot-time reconciler, graceful shutdown, retries with exponential backoff |
| Idempotency | Unique job id, status guard, atomic DB claim, unique recipient per batch |
| Rate limiting | Per-sender and per-batch hourly limits and minimum send delay, all env-configurable, atomic across workers (Lua), overflow deferred to the next window in order |
| Concurrency | Configurable per worker, safe with multiple workers |
| Multiple senders | Seeded Ethereal mailbox pool, selectable per campaign |
| Search | Elasticsearch indexing, search and filters, DB fallback |
| Queue dashboard | Bull Board behind auth |
| Auth | Google OAuth, email/password (bcrypt), Redis-backed httpOnly sessions |
| Slack | OAuth connect/disconnect, live alert on rate limit, encrypted webhook, de-duplicated |
| Email management | List/detail, star, archive, cancel a scheduled email, trash, attachments, sanitised HTML bodies |

### Frontend (matches the provided Figma)

| Screen | What |
|---|---|
| Login | Login with Google, email/password login, sign-up mode |
| Layout | Sidebar with user card and menu (Slack, queue dashboard, logout), Compose button, Scheduled/Sent with live counts |
| Scheduled / Sent | Tables with email, subject, scheduled or sent time and status, search, filter popover, refresh, pagination, auto-refresh, loading skeletons, empty and error states |
| Email detail | Header details, attachments, star, archive, trash (cancels if still scheduled) |
| Compose | From selector, recipient chips, CSV/TXT upload with detected-address count, subject, delay and hourly limit, rich-text editor with the Figma toolbar, attachments, Send Later popover with presets, live schedule preview |
| UX | Reusable component kit, typed API layer, toasts, optimistic star, 401 handling, keyboard-accessible controls |

---

## Demo script (under 5 minutes)

1. `npm run reset:demo`, then log in. Compose an email to 5 addresses with a start time 1 minute out.
2. Show **Scheduled** (times, "Sending" status) and the Bull Board delayed jobs.
3. **Restart scenario**: stop the API and the worker (Ctrl+C), start them again before the send time. The emails still go out at the right time and appear once in **Sent**.
4. **Rate limit / load**: set `MAX_EMAILS_PER_HOUR_PER_SENDER=5`, restart the API and worker, connect Slack, then run `npm run demo:ratelimit -- you@example.com` (or schedule two batches from the same sender by hand). Five go out, five reappear in **Scheduled** at the top of the next hour, and the Slack message arrives.
5. Search a recipient in the search bar.

---

## Security

The project was reviewed with the Cloudflare security-audit skill and hardened afterwards; findings, fixes, regression tests and known gaps are in [docs/SECURITY-AUDIT.md](docs/SECURITY-AUDIT.md). Highlights: the queue dashboard is operator-only, Google sign-in cannot adopt a password account, sign-up/login are rate limited, per-account caps stop one user from monopolising the shared sender pool or the disk, and the worker enforces the persisted schedule itself.

## Tests

`npm test` runs 81 tests (56 API, 25 shared). The integration tests use the real Redis, Postgres and Lua script from `docker-compose`:

- 100 parallel callers never exceed the hourly limit; throttle between sends; independent senders; a new clock hour resets the counter.
- Deferred jobs are re-laid in order, `limit` per hour, with no duplicate slots under parallel callers.
- The same job in two workers sends once; redelivery after success and cancelled emails are skipped; over-limit emails are deferred, not dropped; retries and final failure.
- Slack: posts when connected, silent when not, starts working after a later connect, one alert per sender per hour, removes a revoked webhook, never throws.
- Slot planner (1000 recipients), crypto and signed OAuth state, HTML sanitiser.

---

## Assumptions, shortcuts and trade-offs

- **At-most-once on a mid-send crash.** If a process dies after SMTP accepted a message but before the row was updated, the row is marked `FAILED (interrupted)` instead of being retried, because the brief forbids duplicates. A transactional outbox with provider-side idempotency keys would be needed for exactly-once, and Ethereal offers no such key.
- **Order is preserved per batch by the planner, not strictly under contention.** When several jobs for one sender become due at the same instant, they race for the throttle and can swap places by a few seconds.
- **Clock-hour windows**, not a sliding 60 minutes. Simpler to reason about and to explain; a sender can send its limit at 10:59 and again at 11:00.
- The hourly counter is consumed when a send is attempted, so a failed attempt that is retried counts again (providers also count attempts).
- **Senders are a shared pool** seeded once. Per-user mailbox ownership is out of scope.
- **Attachments** are stored on the local disk shared by the API and worker. Swap in S3 behind `storagePath` for multiple hosts.
- **Account linking:** a Google identity is never attached to an existing password account (the owner logs in with the password instead), because sign-up does not verify email ownership. Adding email verification would let both methods work for one address.
- **No CSRF token** (cookies are `SameSite=Lax` and the API only accepts JSON or multipart). Login and sign-up are rate limited per IP.
- Elasticsearch is eventually consistent (indexed through a queue). Listing without a search term reads Postgres directly, so it is never stale.
- Dev setup runs TypeScript with `tsx`; there is no production Docker image.
