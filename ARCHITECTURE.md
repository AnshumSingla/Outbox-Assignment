# ReachInbox Email Scheduler — Architecture (v1, for review)

Status: **draft, nothing built yet**. Deadline 2026-11-03 07:00 IST.

## 1. Decisions locked

| Area | Choice |
|---|---|
| Repo | npm workspaces monorepo: `apps/api`, `apps/web`, `packages/shared` |
| Backend | Node 24, TypeScript, Express |
| Queue | BullMQ on Redis (delayed jobs, no cron anywhere) |
| DB | PostgreSQL + Prisma |
| Search | Elasticsearch 8 (single node in Docker) |
| SMTP | Ethereal, several sender mailboxes auto-created by a seed script |
| Processes | `api` and `worker` are separate entrypoints from the same codebase |
| Auth | Google OAuth + email/password sign-up/login, session in Redis behind an httpOnly cookie |
| Slack | OAuth v2 "incoming webhook" (explained in §8) |
| Frontend | React + Vite + TypeScript + Tailwind, built to match the Figma |
| Rate limit | Per sender (env ceiling) and per batch (compose "Hourly limit", can only lower it) |
| Infra | `docker-compose`: Postgres, Redis (AOF on), Elasticsearch. Tunnel (cloudflared/ngrok) only for the Slack callback |
| Tests | Vitest unit and integration tests (integration runs against the Docker Redis/Postgres) |
| Figma scope | Every visible control does something (inventory in §10) |

## 2. System overview

```
                ┌────────────────────────── Browser (React SPA, Vite) ───────────────────────────┐
                │  /login  /scheduled  /sent  /emails/:id  /compose        TanStack Query        │
                └───────────────┬────────────────────────────────────────────────────────────────┘
                                │ same-origin /api (Vite proxy in dev), httpOnly session cookie
                ┌───────────────▼───────────────┐         OAuth           ┌──────────────┐
                │        API  (Express)         │◄───────────────────────►│ Google, Slack│
                │ auth · campaigns · emails ·   │                         └──────────────┘
                │ search · slack · /admin/queues│
                └──┬──────────┬──────────┬──────┘
         Prisma    │          │ addBulk  │ ES query
       ┌───────────▼──┐  ┌────▼──────────▼─────────┐   ┌────────────────┐
       │  PostgreSQL  │  │ Redis                   │   │ Elasticsearch  │
       │ source of    │  │ BullMQ: email-send,     │   │ index "emails" │
       │ truth        │  │  search-index           │   │ (projection)   │
       └───────▲──────┘  │ rate counters, throttle │   └───────▲────────┘
               │         │ sessions                │           │
               │         └────▲────────────────────┘           │
               │              │ jobs                           │
        ┌──────┴──────────────┴───────────────────────┐        │
        │        WORKER process(es)  (BullMQ Worker)  ├────────┘
        │ claim → limit → send (nodemailer) → record  │──► Ethereal SMTP
        │ on hourly-limit hit ──► Slack webhook POST  │──► Slack
        └─────────────────────────────────────────────┘
```

The database holds the truth. Redis holds the timing: a BullMQ delayed job per email. Elasticsearch is a read projection that we rebuild from the DB.

## 3. Repository layout

```
/
├─ docker-compose.yml            postgres, redis (appendonly yes), elasticsearch
├─ .env.example
├─ package.json                  workspaces + root scripts (dev, build, test, seed)
├─ packages/shared/src/          zod schemas + TS types for every API request/response, enums
├─ apps/api/
│  ├─ prisma/schema.prisma, seed.ts   (seed creates Ethereal senders)
│  └─ src/
│     ├─ config/env.ts           zod-validated env, no hardcoded limits
│     ├─ lib/                    prisma, redis, logger, elastic, mailer (transport cache)
│     ├─ queues/                 queue definitions + job payload types
│     ├─ modules/
│     │  ├─ auth/                google, local (argon2), session, requireAuth
│     │  ├─ campaigns/           create (plan + enqueue), recipients parsing
│     │  ├─ emails/              list, detail, star, archive, cancel (trash)
│     │  ├─ search/              ES mapping, indexer, query builder
│     │  ├─ senders/             list
│     │  ├─ attachments/         multer upload, local disk storage
│     │  └─ slack/               OAuth connect/callback/disconnect, notifier
│     ├─ scheduler/              slotPlanner.ts, rateLimiter.ts (+ Lua), reconciler.ts
│     ├─ worker/                 sendEmail.processor.ts, indexEmail.processor.ts
│     ├─ server.ts               API entrypoint (+ Bull Board at /admin/queues)
│     └─ worker.ts               worker entrypoint
└─ apps/web/src/
   ├─ api/                       typed client + TanStack Query hooks
   ├─ components/ui/             Button, Input, Modal, Popover, Chip, Badge, Avatar,
   │                             EmailList, EmptyState, Spinner, Toast, DateTimePicker
   ├─ components/editor/         TipTap rich-text editor + toolbar
   ├─ features/                  auth, layout (Sidebar, UserMenu), emails, compose, search
   ├─ pages/                     Login, Scheduled, Sent, EmailDetail, Compose
   └─ types/ (re-exported from @shared)
```

## 4. Data model (Prisma, abridged)

```prisma
model User {
  id           String   @id @default(cuid())
  email        String   @unique
  name         String
  avatarUrl    String?
  googleId     String?  @unique
  passwordHash String?              // null for Google-only accounts
  campaigns    Campaign[]
  slack        SlackIntegration?
}

model Sender {                       // seeded Ethereal mailboxes, shared pool
  id        String @id @default(cuid())
  name      String
  email     String @unique
  smtpHost  String
  smtpPort  Int
  smtpUser  String
  smtpPass  String
}

model Campaign {                     // one "Compose → Schedule" action
  id          String   @id @default(cuid())
  userId      String
  senderId    String
  subject     String
  bodyHtml    String
  bodyText    String                 // plain-text version for search and multipart
  startAt     DateTime
  delayMs     Int
  hourlyLimit Int                    // min(form value, MAX_EMAILS_PER_HOUR_PER_SENDER)
  emails      Email[]
  attachments Attachment[]
  createdAt   DateTime @default(now())
}

enum EmailStatus { SCHEDULED SENDING SENT FAILED CANCELLED }

model Email {                        // one row per recipient = one BullMQ job
  id           String      @id @default(cuid())   // also the BullMQ jobId
  campaignId   String
  userId       String
  senderId     String
  toEmail      String
  status       EmailStatus @default(SCHEDULED)
  scheduledAt  DateTime
  sentAt       DateTime?
  deferrals    Int         @default(0)            // times pushed to a later hour window
  attempts     Int         @default(0)
  lastError    String?
  messageId    String?
  previewUrl   String?                            // Ethereal "view message" link
  starred      Boolean     @default(false)
  archived     Boolean     @default(false)
  @@unique([campaignId, toEmail])                 // no duplicate recipients per batch
  @@index([userId, status, scheduledAt])
}

model Attachment { id String @id; campaignId String; filename String; mimeType String; size Int; storagePath String }

model SlackIntegration {
  userId     String @id
  teamName   String
  channel    String
  webhookUrl String                                 // encrypted at rest with APP_SECRET
  createdAt  DateTime @default(now())
}
```

## 5. Scheduling flow

**`POST /api/campaigns`** (multipart: JSON fields + attachments)

1. Validate with the shared zod schema: sender, subject, body, `recipients[]`, `startAt` (ISO UTC), `delayMs`, `hourlyLimit`. The browser parses the CSV so it can show the count and chips. The server checks it again: valid emails only, lowercased, deduplicated.
2. **Plan slots** (`slotPlanner.ts`). This is a pure function that is easy to unit-test. For recipient *i*:
   `scheduledAt_i = startAt + floor(i / hourlyLimit) * 1h + (i mod hourlyLimit) * delayMs`
   A batch of 1000 is therefore spread across hour windows from the start.
3. **One DB transaction** writes the Campaign, all Email rows (`createMany`) and the Attachment rows.
4. **Enqueue after commit**: `emailSendQueue.addBulk()` in chunks of 500, one job each:
   `{ name: 'send', data: { emailId }, opts: { jobId: emailId, delay: scheduledAt - now, attempts: 3, backoff: exponential 30s, removeOnComplete: 1000 } }`
   Because `jobId = emailId`, BullMQ ignores a second add of the same email. Enqueueing is idempotent.
5. Enqueue `search-index` jobs for the new rows. Respond `201 { campaignId, count, firstAt, lastAt }`.

"Send now" uses the same path with `startAt = now`.

**Gap between commit and enqueue.** If the API dies after step 3 and before step 4, those rows have no job. `reconciler.ts` runs **once at worker startup**. This is a boot-time check, not a timer. It pages through `SCHEDULED` emails, re-adds any missing job (the jobId dedupe makes this safe) and re-queues stale `SENDING` rows according to the policy in §6.

## 6. Worker: sending, idempotency, concurrency

`new Worker('email-send', processor, { concurrency: WORKER_CONCURRENCY })`. You can run several worker processes; nothing important lives in memory.

Processor for `{ emailId }`:

1. **Load the row.** If the status is anything other than `SCHEDULED`, return without doing anything. This covers already sent, cancelled (Trash) and duplicate deliveries.
2. **Atomic Redis gate** (`rateLimiter.ts`, a single Lua script so parallel jobs can't race):
   - *Throttle*: `SET throttle:sender:{id} 1 NX PX MIN_SEND_INTERVAL_MS`. If the key already exists, the job goes back to delayed for the key's remaining TTL. This enforces the minimum gap between sends for each sender, across all workers.
   - *Hourly counters*: `rl:sender:{id}:{yyyymmddhh}` against `MAX_EMAILS_PER_HOUR_PER_SENDER`, and `rl:campaign:{id}:{yyyymmddhh}` against the campaign's `hourlyLimit`. Both are checked and incremented together, with a 2h TTL.
   - Result: `OK`, `THROTTLED(ms)` or `LIMITED(nextWindowStart)`.
3. **On `LIMITED`**: nothing is dropped and nothing fails.
   `rank = INCR rl:deferq:{sender}:{nextWindow}` → `newTime = nextWindowStart + rank * MIN_SEND_INTERVAL_MS`.
   Update `Email.scheduledAt` and `deferrals++` in the DB, call `job.moveToDelayed(newTime)` and throw `DelayedError`. The rank counter makes deferred jobs replay in the order they hit the limit, which keeps order as close as possible.
   Then fire the Slack alert once per (user, sender, window), deduplicated with `SET slack:notified:{user}:{sender}:{window} NX`.
4. **DB claim**: `UPDATE email SET status='SENDING', attempts=attempts+1 WHERE id=$1 AND status='SCHEDULED'`. If 0 rows change, another worker owns the email, so stop. This is the final guard against double sends.
5. **Send** with nodemailer using the sender's cached pooled transport. The `Message-ID` is `<emailId@reachinbox.local>`. Attachments are read from disk.
6. **Record** `SENT`, `sentAt`, `messageId`, `previewUrl = getTestMessageUrl(info)`. Enqueue a `search-index` job.
7. **On error**: if attempts remain, set the row back to `SCHEDULED` and rethrow so BullMQ retries with backoff. On the last attempt, set `FAILED` with `lastError`.

**Crash during `SENDING`.** We can't know whether SMTP accepted the message. We choose **at-most-once**: a row left in `SENDING` for more than 2 minutes is marked `FAILED ("interrupted, may have been sent")` and is not re-sent. This trade-off goes in the README, because the brief rules out duplicates.

**Graceful shutdown**: on SIGTERM/SIGINT, `worker.close()` waits for active jobs to finish.

## 7. Persistence across restarts

- Delayed jobs live in Redis sorted sets. Redis runs with `appendonly yes` (`appendfsync everysec`) on a Docker volume, so jobs survive Redis restarts too, not just Node restarts.
- Postgres is on a volume. On startup the API and worker reconnect, BullMQ picks up the delayed jobs at their original times, and the reconciler fills any enqueue gap.
- Demo: schedule emails two minutes out → stop the API and worker → start them again → the emails send at the right time and appear in Sent exactly once.

## 8. Slack alerts, in plain terms

We register a small "Slack app" once at api.slack.com. When a user clicks **Connect Slack**, Slack's own page asks them to pick a channel. Slack then gives our backend a private URL (an *incoming webhook*). Sending an HTTP POST to that URL posts a message in that channel. We store that URL for the user, and that's the whole integration.

- `GET /api/integrations/slack/connect` redirects to `slack.com/oauth/v2/authorize?scope=incoming-webhook&state=<signed>`.
- `GET /api/integrations/slack/callback` verifies the HMAC-signed `state` (userId, nonce, expiry), exchanges the code via `oauth.v2.access`, upserts `SlackIntegration`, and redirects to the dashboard with a toast. Signing `state` means the callback works even though it arrives on the tunnel domain without the localhost cookie.
- `DELETE /api/integrations/slack` removes the row (the disconnect path).
- The worker looks up the integration **at the moment the limit is hit**. No row means no message and no error. Connecting later starts alerts with no restart. If Slack returns an error, we log it; the send pipeline is never affected.
- Message: "Sender oliver@… hit 50/hr. 312 emails moved to the 14:00 window (campaign 'Meeting follow-up')."
- Slack requires an HTTPS redirect URL, so a cloudflared/ngrok tunnel fronts the API for this one callback.

## 9. Search (Elasticsearch)

- Index `emails`: `id, userId, campaignId` (keyword), `toEmail` (text + keyword), `subject, bodyText` (text), `senderEmail, status` (keyword), `scheduledAt, sentAt` (date), `starred, archived` (bool).
- Every DB change enqueues `search-index { emailId }`. Its processor reads the **current** DB row and upserts the document, so indexing is idempotent and always converges, with retries if ES is down. `npm run reindex` rebuilds the whole index.
- `GET /api/emails?tab=scheduled|sent&q=&status=&senderId=&from=&to=&starred=&page=`
  - with `q`: ES `multi_match` (toEmail^3, subject^2, bodyText) plus filters `userId`, the tab's statuses, `archived=false` and the optional filters
  - without `q`: plain Prisma query (always fresh, no indexing lag)

## 10. Frontend: Figma control inventory

| Screen | Control | Behaviour |
|---|---|---|
| Login | Login with Google | Full-page redirect to `/api/auth/google`, returns to `/scheduled` |
| Login | Email ID / Password / Login | `POST /api/auth/login`, inline field errors, toast on bad credentials |
| Login | "or sign up through email" | Switches the same card to sign-up mode (name + email + password) → `POST /api/auth/signup` |
| Sidebar | User card + chevron | Menu: name/email/avatar, **Connect / Disconnect Slack**, Queue dashboard (Bull Board), **Logout** |
| Sidebar | Compose | Opens `/compose` |
| Sidebar | Scheduled (n) / Sent (n) | Tab routes; counts from `GET /api/emails/counts`, refreshed while polling |
| List | Search | Debounced 300 ms → ES search within the current tab |
| List | Filter icon | Popover: status (sent/failed on the Sent tab), sender, date range, starred only, show archived |
| List | Refresh icon | Refetches list and counts (the list also polls every 5 s) |
| List row | Click | `/emails/:id` |
| List row | Time badge | Orange clock with scheduled time (Scheduled tab) / grey "Sent" or red "Failed" (Sent tab) |
| List row | Star | Toggles `starred` (optimistic update) |
| Detail | ← back | Returns to the tab you came from |
| Detail | Star / Archive / Trash | Star toggles. Archive hides it from lists. Trash on a scheduled email **cancels** it (removes the BullMQ job, status `CANCELLED`); on a sent email it removes it from lists |
| Detail | "to me ▾" | Expands headers: from, to, date, Message-ID, Ethereal preview link |
| Detail | Attachment cards | Download via `GET /api/attachments/:id` |
| Detail | Avatar (top right) | Same user menu |
| Compose | ← back | Leaves; confirms if the draft isn't empty |
| Compose | From ▾ | Sender dropdown (`GET /api/senders`) |
| Compose | To chips / "+N" / Upload List | Type or paste addresses, or upload a CSV/TXT (papaparse, any column matching an email regex). Shows the detected count; "+N" expands the full list in a modal |
| Compose | Subject, Delay between 2 emails, Hourly Limit | Validated inputs. The hourly limit is capped at the server ceiling and shows a hint |
| Compose | Editor toolbar | TipTap: undo, redo, text size, bold, italic, underline, align, line height, ordered/bullet list, indent, outdent, quote, strikethrough |
| Compose | Paperclip | Attachment picker (size limit per file), shown as thumbnails/cards |
| Compose | Clock → Send Later popover | Date-time picker + presets (Tomorrow, 10:00, 11:00, 15:00), Cancel/Done. Once chosen, the button reads **Send Later** |
| Compose | Send / Send Later | `POST /api/campaigns` → toast "Scheduled 120 emails, first at 10:00" → `/scheduled` |

Shared UX: loading skeletons, empty states for each tab, error toasts, a 401 interceptor that redirects to `/login`. The Figma decides all visuals. Where the Figma says nothing (filter popover, user menu, empty states, toasts) we follow the copy and restraint rules from the anthropics/skills `frontend-design` skill.

## 11. API surface

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/auth/google`, `/api/auth/google/callback` | Google OAuth |
| POST | `/api/auth/signup`, `/api/auth/login`, `/api/auth/logout` | Email/password, logout |
| GET | `/api/auth/me` | Current user + slackConnected |
| GET | `/api/senders` | Sender pool |
| POST | `/api/campaigns` | Schedule a batch (multipart) |
| GET | `/api/emails`, `/api/emails/counts`, `/api/emails/:id` | List/search, counts, detail |
| PATCH | `/api/emails/:id` | `{ starred?, archived? }` |
| DELETE | `/api/emails/:id` | Cancel if scheduled, otherwise trash |
| GET | `/api/attachments/:id` | Download |
| GET/DELETE | `/api/integrations/slack/*` | Connect, callback, disconnect |
| GET | `/admin/queues` | Bull Board (requires login) |

Every endpoint except auth requires a session and is scoped to `req.user.id`.

## 12. Configuration (`.env`)

`DATABASE_URL, REDIS_URL, ELASTICSEARCH_URL, SESSION_SECRET, APP_SECRET, WEB_ORIGIN, API_PUBLIC_URL (tunnel), GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, SLACK_CLIENT_ID, SLACK_CLIENT_SECRET, WORKER_CONCURRENCY=5, MIN_SEND_INTERVAL_MS=2000, MAX_EMAILS_PER_HOUR_PER_SENDER=50, SENDER_COUNT=3, MAX_ATTACHMENT_MB=5`

## 13. Behaviour under load (1000+ emails at the same time)

1. The planner spreads the batch: with `hourlyLimit=50`, the 1000 emails land across 20 hour windows at `delayMs` spacing.
2. `addBulk` inserts them in 2 round trips.
3. Several campaigns on the same sender can still collide. The Redis gate then lets only 50 per sender per hour through, at least 2 s apart. The rest move into the next window in rank order.
4. Slack gets one alert per sender per window, not one per job.
5. Different senders send in parallel, up to `WORKER_CONCURRENCY` per worker process.
6. Nothing is ever dropped. The Bull Board shows delayed, active and completed counts live (this is the bonus demo).

## 14. Tests (Vitest)

- Unit: `slotPlanner` (windows, ordering), recipient/CSV parsing, signed Slack `state`, the processor's state machine with fakes.
- Integration (Docker Redis/Postgres): the Lua rate limiter under 50 parallel calls never exceeds the limit; duplicate `addBulk` produces no duplicate jobs; the double-claim guard means two processors on one email send once; deferral moves the job into the next window.

## 15. Build order (time-boxed to 07:00)

| Slot (IST) | Work |
|---|---|
| 03:35–03:55 | Scaffold workspaces, docker-compose, Prisma schema + migration, env, Ethereal seed |
| 03:55–04:45 | Campaign API, planner, enqueue, worker, rate limiter, claim/idempotency, reconciler, Bull Board |
| 04:45–05:25 | Web: login UI, layout, Scheduled/Sent lists, compose with CSV + scheduling |
| 05:25–05:45 | Google OAuth + email/password sessions |
| 05:45–06:00 | Slack OAuth + notifier |
| 06:00–06:15 | ES indexer + search/filter |
| 06:15–06:30 | Rich text, attachments, detail view, star/archive/trash |
| 06:30–06:40 | Tests |
| 06:40–07:00 | README, demo video, push, invite reviewers, submit form |

**If we fall behind, cut in this order**: integration tests → attachments → rich-text toolbar extras → filter popover. The core brief (scheduler, persistence, limits, Slack, ES, Bull Board, Google login, tables) stays.

**Start these yourself now, in parallel** (they need your accounts):
1. Google Cloud Console → OAuth client (Web). Redirect `http://localhost:4000/api/auth/google/callback`, origin `http://localhost:5173`.
2. api.slack.com/apps → new app → OAuth scope `incoming-webhook`. Redirect `https://<tunnel>/api/integrations/slack/callback`.
3. Install `cloudflared` (or log in to ngrok) for the tunnel.
4. Create the private GitHub repo and invite `Mitrajit` and `Yadav036`.
5. Make sure Docker Desktop is running.

## 16. Assumptions and trade-offs (go into the README)

- Senders are a shared, seeded pool. Per-tenant sender ownership is out of scope.
- At-most-once delivery when a send is interrupted (§6).
- The hourly window is aligned to the clock hour (`yyyymmddhh`), not a sliding 60 minutes. It's simpler and easy to explain.
- Attachments are stored on local disk that the API and worker share. The storage interface lets us swap in S3 later.
- ES is eventually consistent; plain listing reads from Postgres.
