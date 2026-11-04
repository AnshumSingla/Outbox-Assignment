# Hosting this project

Everything runs on **one small Linux server** with Docker Compose. That is deliberate: this app needs a worker process that shares a disk with the API (attachments), Redis that persists to disk (scheduled jobs survive restarts), and Elasticsearch. A single host gives you all of that for about the price of a coffee a month. Free app platforms usually cannot (see "Why not Render, Railway or Fly" below).

```
Internet ──443──► Caddy ──► /api, /admin, /health ──► api ──┐
                    │                                       ├──► postgres  (password, internal only)
                    └──► React build (static)      worker ──┤──► redis     (password, AOF, internal only)
                                                            └──► elasticsearch (internal only)
                                                  uploads volume shared by api + worker
```

Only ports 80 and 443 are published. HTTPS certificates are issued and renewed automatically.

## 1. What you need

| Need | Notes |
|---|---|
| A Linux server with **4 GB RAM**, 2 vCPU, 20 GB disk | Elasticsearch alone wants about 1 GB. Hetzner CX22 (about 4 EUR a month) or any 4 GB VPS works. Oracle Cloud's Always Free ARM instance also works and costs nothing, but capacity is often unavailable. |
| A **domain name** with an A record pointing at the server | Needed for HTTPS, and Google and Slack only accept HTTPS redirect URLs. A cheap domain or a free subdomain you control is fine. A bare IP address will not work for OAuth. |
| Your Google and Slack OAuth apps | The same ones you already use, with two new redirect URLs (step 4). |

Outbound access to the internet is required: Ethereal SMTP (port 587), `api.nodemailer.com` (creating sender mailboxes), Google and Slack.

## 2. Prepare the server (once)

1. Create an Ubuntu 24.04 server. Open the firewall for **22, 80 and 443** only.
2. Point your domain's **A record** at the server's IP and wait until `ping your.domain` shows that IP.
3. SSH in and install Docker:
   ```bash
   curl -fsSL https://get.docker.com | sh
   ```
4. Get the code onto the server. For a private GitHub repo use a read-only fine-grained token or a deploy key:
   ```bash
   git clone https://github.com/AnshumSingla/Outbox-Assignment.git
   cd Outbox-Assignment
   ```

## 3. Configure and start

```bash
cp .env.prod.example .env.prod
nano .env.prod        # fill it in
```

Set `SITE_ADDRESS` (hostname only) and `PUBLIC_URL` (same host with `https://`). Generate each secret with `openssl rand -hex 32` (`POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `SESSION_SECRET`, `APP_SECRET`). Add your Google and Slack credentials, and put **your own login email in `ADMIN_EMAILS`**, otherwise nobody can open the queue dashboard. Keep `.env.prod` out of git (it is already ignored).

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
```

The first start takes a few minutes (it builds the images, applies the database migration and creates the Ethereal sender mailboxes). Then:

```bash
curl https://your.domain/health        # {"ok":true}
```

Open `https://your.domain` and you should see the login page.

## 4. Register the redirect URLs (replaces the tunnel)

- **Google Cloud Console**, your OAuth client: add the authorized JavaScript origin `https://your.domain` and the authorized redirect URI `https://your.domain/api/auth/google/callback`. If the consent screen asks for it, add your domain under *Authorized domains*. While the app is in Testing mode, add the Google accounts that will log in as test users, or publish the app.
- **Slack app, OAuth & Permissions**: add the redirect URL `https://your.domain/api/integrations/slack/callback`.

You no longer need cloudflared: the hosted site is the public callback.

## 5. Day-to-day

All commands are run in the repo folder on the server, with `docker compose -f docker-compose.prod.yml --env-file .env.prod` in front (shortened to `dc` below).

| Task | Command |
|---|---|
| Status | `dc ps` |
| Live logs | `dc logs -f api worker` |
| **Restart scenario for the demo** | `dc restart worker api` (queued emails still send on time) |
| More workers | `dc up -d --scale worker=2` |
| Deploy an update | `git pull && dc up -d --build` |
| Reset demo data | `dc exec api npm run reset:demo` |
| Back up the database | `dc exec -T postgres pg_dump -U reachinbox reachinbox > backup.sql` |
| Stop everything (keeps data) | `dc down` |

Data lives in Docker volumes (`pgdata`, `redisdata`, `esdata`, `uploads`). `dc down -v` deletes them.

## 6. Security checklist

- Only Caddy is exposed; Postgres, Redis and Elasticsearch are internal, and Postgres and Redis need passwords.
- `NODE_ENV=production` is set by the compose file, so the session cookie is `Secure`.
- `/admin/queues` works only for emails in `ADMIN_EMAILS`.
- Turn on automatic security updates (`sudo apt install unattended-upgrades`) and, if you like, `ufw allow 22,80,443/tcp`.
- Rotate any secret that has ever been pasted into chat or committed.

## 7. Troubleshooting

| Symptom | Likely cause |
|---|---|
| Browser shows a certificate error or Caddy logs `challenge failed` | The A record does not point at this server yet, or ports 80 and 443 are blocked by the firewall. |
| `migrate` exits with an error | `dc logs migrate`. Usually a wrong or empty `POSTGRES_PASSWORD` that changed after the first run; run `dc down -v` once to start with a clean database. |
| Elasticsearch never gets healthy | Too little memory. Use a 4 GB server, or lower `ES_JAVA_OPTS`. Search falls back to the database meanwhile. |
| Google says `redirect_uri_mismatch` | The URI in the console is not exactly `https://your.domain/api/auth/google/callback`. |
| Login works but you are sent back to the login page | `PUBLIC_URL` does not match the address you open in the browser. |
| Emails stay "Sending" or fail | The server blocks outbound SMTP to Ethereal (port 587). Check `dc logs worker`. |

## 8. Why not Render, Railway or Fly

They can run the containers, but this app has three needs that fit badly:

1. **Shared disk.** The API writes attachments and the worker reads them. Separate services do not share a filesystem, so sending an email with an attachment would fail unless you add object storage (S3) first.
2. **Redis persistence.** Scheduled emails are delayed jobs in Redis. The managed free Redis tiers usually do not persist reliably, which breaks the restart guarantee.
3. **Elasticsearch** is not offered for free, and the brief requires it (without it, search silently falls back to the database).

## 9. What was verified

The production stack was built and run locally with the same compose file, using `SITE_ADDRESS=localhost` (Caddy's self-signed certificate): all four images build (including the full React build), migrations apply, only ports 80 and 443 are published, Redis refuses unauthenticated access, the session cookie is `Secure; HttpOnly; SameSite=Lax`, an ordinary user gets 403 on `/admin/queues`, and an email with an attachment was scheduled, picked up by the worker, and sent through Ethereal.

**Not verified:** a real server, a real Let's Encrypt certificate, ARM hosts, and the Google and Slack redirects on a public domain (they need your accounts and domain).
