# Demo video script (target 4:45, hard limit 5:00)

Everything the brief asks the video to show, in the order it should appear:

| Brief requirement | Where it is in this script |
|---|---|
| Creating scheduled emails (frontend) | 1:30 to 2:10 |
| Dashboard with Scheduled and Sent emails | 2:10 to 2:35 and 3:05 to 3:30 |
| **Restart scenario**: stop server, start again, future emails still send | 2:35 to 3:30 |
| (Bonus) rate limiting and delay under load | 3:30 to 4:30 |
| Real Google login, name, email and avatar in the header, logout | 0:55 to 1:10 |
| Slack "Connect" with real OAuth, then a **live** Slack message on a rate-limit hit | 1:10 to 1:30 and 3:50 to 4:15 |
| Elasticsearch search, live BullMQ dashboard, multiple senders, CSV upload with count | 1:30 to 2:35 |

---

## Before you press record (10 minutes)

1. **Docker running**, then in the repo root: `docker compose up -d`
2. **Clean slate**: `npm run reset:demo`
3. **Four terminals**, big font, side by side with the browser. Name the tabs: `API`, `WORKER`, `WEB`, `TUNNEL`.
   - `npm run dev:api`
   - `npm run dev:worker`
   - `npm run dev:web`
   - `cloudflared tunnel --url http://localhost:4000`
4. **Tunnel URL**: copy the new `https://....trycloudflare.com` into `API_PUBLIC_URL` in `apps/api/.env` and into the Slack app's *Redirect URLs* (`.../api/integrations/slack/callback`), then restart the API. (It changes every time the tunnel restarts.)
5. **Operator account**: `ADMIN_EMAILS` in `apps/api/.env` must contain the Google account you will log in with, otherwise the queue dashboard link will not appear.
6. **Sender limit for the bonus**: `MAX_EMAILS_PER_HOUR_PER_SENDER=5` in `apps/api/.env` (it already is). Restart API and worker after any `.env` change.
7. **Slack**: have a Slack window open on the channel you will pick. The workspace and the app must exist; you will connect on camera.
8. **Google**: your account must be a test user of the OAuth consent screen (or the app published). Log out of the app before recording.
9. **Make `leads.csv`** on your desktop:
   ```csv
   name,email
   Aarav,aarav@example.com
   Diya,diya@example.com
   Kabir,kabir@example.com
   Meera,meera@example.com
   Rohan,rohan@example.com
   ```
10. **Hide secrets**: never show `apps/api/.env`, the Google client secret or the Slack secret. Close those files.
11. Do one full dry run. Time the restart section; it is the only part that depends on a clock.

---

## Script

Narration is written to be read at a relaxed pace (about 150 words a minute). Lines in *italics* are what you do, not say.

### 0:00 to 0:25 Introduction (face camera or title slide: repo name + your name)

> Hi, I'm **Anshum Singla**, and this is my submission for the Software Development Engineer internship at Outbox Labs. [Optional one line: your college or year, or something you've built.]
>
> The task was a production-style **email job scheduler with a dashboard**: people schedule emails through an API, and a queue sends them at exactly the right time, even if the server restarts. I'll show it working, then the part I care most about: what happens when things go wrong.

### 0:25 to 0:55 What it is, in 30 seconds (README architecture diagram or the four terminals)

> It's a TypeScript monorepo. An **Express API** writes every email to **Postgres**, and schedules one **BullMQ delayed job** per email in **Redis**. There are no cron jobs anywhere. A separate **worker** process picks each job up at its time and sends it through **Ethereal**, a fake SMTP service, using several sender mailboxes.
>
> Rate limits are enforced in one atomic Redis script, so they're safe across any number of workers. **Elasticsearch** powers search. The frontend is React with Tailwind, built from the Figma.

*On screen: README "Architecture" diagram, or point at the API, WORKER and WEB terminals.*

### 0:55 to 1:10 Real Google login (browser, login page)

*Click "Login with Google", choose your account.*

> Login is real Google OAuth, no mock. After it, I land on the dashboard, and the header shows my **name, email and avatar**, with logout in the same menu.

*Open the account menu so name, email and avatar are visible, then close it.*

### 1:10 to 1:30 Connect Slack (account menu)

*Account menu, "Connect Slack". Pick the channel, click Allow. The toast "Slack connected" appears.*

> Next, Slack. "Connect Slack" runs a real OAuth flow, and the backend stores an encrypted webhook for my account. Later, when a sender hits its hourly limit, the worker will post to this channel. If a user hasn't connected Slack, nothing breaks, they just don't get alerts.

*Fallback if the tunnel is down: say "I connected this beforehand", open the menu and show "Disconnect Slack (#channel)".*

### 1:30 to 2:10 Schedule emails (Compose)

*Click Compose.*

> Compose has a **From** dropdown, because there are multiple sender mailboxes. I'll pick Sender 2.

*Choose Sender 2. Click "Upload List" and choose `leads.csv`.*

> I upload a CSV of leads, and it detects the addresses and shows the count: five recipients.

*Point at "5 recipients, 5 detected in leads.csv".*

*Subject: `Quick intro`. In the editor type a sentence and make one word bold.*

> There's a rich text editor, and attachments work too. Now the pacing: **delay between emails, 3 seconds**, and the **hourly limit**, 5. The page shows exactly when the first and last email will go.

*Delay `3`, Hourly Limit `5`. Click the clock icon, type a date and time about 90 seconds from now (the minute after next), click Done. Then press "Send Later".*

> I'm scheduling these for about a minute and a half from now. Remember that, because we're about to restart everything before they send.

*The toast "Scheduled 5 emails..." appears and the app opens Scheduled.*

### 2:10 to 2:35 Dashboard, search, detail, queue (Scheduled tab)

> Here's the **Scheduled** tab: recipient, subject, scheduled time and status, with counts in the sidebar. Search is backed by **Elasticsearch**.

*Type `kabir` in the search box; one row appears. Clear it.*

*Click a row to open the detail view; point at "to ..." (expand) then go back.*

> And this is the live **BullMQ dashboard**: five delayed jobs, one per email.

*Account menu, "Queue dashboard" (new tab). Show `email-send` with 5 delayed, then close the tab.*

### 2:35 to 3:30 The restart scenario (this is the key moment)

*Switch to the terminals. Show the clock or the scheduled time on screen.*

> Now the important test. These emails are scheduled and **not sent yet**. I'm going to kill the API and the worker.

*Ctrl+C in WORKER, then in API. Show both stopped.*

> Everything that was in memory is gone. The schedule survives because it lives in Redis, which is configured to persist to disk, and in Postgres, which is the source of truth. Starting them again:

*Run `npm run dev:api` and `npm run dev:worker`. In the WORKER log point at `reconciliation finished ... checked: 5`.*

> On boot, the worker checks for any scheduled email that is missing a job and recreates it. It's a one-time check, not a timer. Nothing was lost, and nothing will be sent twice, because each job's id is the email's id.

*Refresh the browser, Scheduled tab still shows the five emails.*

### 3:05 to 3:30 They send on time (Scheduled turns into Sent)

*Watch the WORKER log. When the time arrives, `email sent` lines appear about 3 seconds apart.*

> There they go, three seconds apart, exactly as configured, from the restarted worker.

*Switch to the Sent tab: five rows, status "Sent", with sent times. Open one, click "View delivered message" and show the Ethereal page for a second.*

> Sent shows status and time, and every message can be opened on Ethereal. If your clock is off and the emails are still waiting, cut here and rejoin when they send.

### 3:30 to 4:30 Bonus: rate limit and load

*Switch to a terminal in the repo root.*

> Finally, behaviour under load. This sender may send **five emails an hour**. I'll schedule **two overlapping batches of five** from the same sender, at the same moment, so ten emails compete for five slots.

*Run `npm run demo:ratelimit -- <your google email>` and let it print.*

> Five go out now. The other five are **not dropped or failed**. The worker moves them into the next hour's window and keeps them in order.

*Show the Sent tab gaining five rows, and the Scheduled tab with five rows dated at the top of the next hour.*

> And because I connected Slack earlier, the worker just posted a real message to the channel. This is a live call, deduplicated to one alert per sender per hour.

*Switch to the Slack window: the "hit its hourly limit" message is visible. Read it aloud.*

> I also stress-tested this at scale: **25 users, 1,000 plus emails at the same instant, a worker killed mid-run, Redis restarted**. 54 of 54 checks pass: zero duplicate sends, the hourly limit never exceeded, spacing always respected.

*On screen: terminal output from `npm run stress` showing `54/54 checks passed` (recorded earlier, not run live; it takes about two minutes).*

### 4:30 to 4:50 Wrap-up (face camera or repo page)

> To recap: BullMQ delayed jobs with no cron, persistence across restarts, no duplicate sends, configurable concurrency, per-sender hourly limits and a minimum delay between sends, Slack alerts, Elasticsearch search and a live queue dashboard. There are **81 automated tests**, and I ran a security audit and fixed what it found. The README covers setup, architecture and the trade-offs I made.
>
> Thanks for watching, I'm Anshum Singla, and I'd love to talk about it.

---

## If something goes wrong on camera

| Problem | Do this |
|---|---|
| "Connect Slack" errors | The tunnel URL changed. Update `API_PUBLIC_URL` and the Slack redirect URL, restart the API. Or use the fallback line at 1:10. |
| Emails sent before you finished restarting | Pick a send time further out (3 minutes) and cut the dead air in editing. |
| The queue dashboard link is missing | Your login email is not in `ADMIN_EMAILS`. Add it and restart the API. |
| `demo:ratelimit` says no user | Log in once first; use the exact email you log in with. |
| Alert not in Slack | Check the log for `hourly limit reached`; if Slack was not connected when it fired, run `npm run demo:ratelimit` again after connecting (it alerts once per sender per hour, `npm run reset:demo` clears that). |
| Too long | Cut the architecture section to 15 seconds and skip the search demo. Never cut the restart section. |

## Recording tips

- Record at 1080p, browser zoom 110 to 125 percent, terminal font large enough to read in a small window.
- Keep the script open on a second monitor and do not read it word for word; the timings above leave a little slack.
- Review the final file once for any visible secret (client IDs and secrets, `.env`, cookies) before uploading.
