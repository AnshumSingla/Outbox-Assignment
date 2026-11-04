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

## Quick start for outbox.anshumsingla.tech

1. **Get a server.** Any Ubuntu 24.04 server with **4 GB RAM** and a public IP. Cheapest good option: a Hetzner Cloud 4 GB plan (roughly 4 to 6 EUR a month, check current pricing). If you have the GitHub Student Developer Pack, a DigitalOcean 4 GB droplet (Bangalore region) is covered by the $200 credit for most of a year. Choose Ubuntu 24.04, add your SSH key, and note the server's IP.
2. **Point the subdomain at it.** In your domain registrar's DNS panel (your nameservers are the OrderBox ones, so it is the `.tech` registrar's *DNS Management* page) add one record:

   | Type | Host | Points to | TTL |
   |---|---|---|---|
   | A | `outbox` | the server's IP | 300 (or the lowest allowed) |

   Leave the existing root-domain records alone: your main site keeps working. Check with `nslookup outbox.anshumsingla.tech` until it shows the IP.
3. **Set up the server.** SSH in, then:
   ```bash
   git clone https://github.com/AnshumSingla/Outbox-Assignment.git   # private repo: use a read-only token
   cd Outbox-Assignment
   sudo bash deploy/bootstrap.sh outbox.anshumsingla.tech
   ```
   It installs Docker, adds swap, enables a firewall (22, 80, 443), turns on security updates, creates `.env.prod` with fresh secrets, and warns you if DNS is not pointing at the server yet.
4. **Fill in the credentials**: `nano .env.prod` and add `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, and your login email in `ADMIN_EMAILS`.
5. **Register the redirect URLs** (section 4 below):
   - Google: origin `https://outbox.anshumsingla.tech`, redirect `https://outbox.anshumsingla.tech/api/auth/google/callback`, and add `anshumsingla.tech` under *Authorized domains*.
   - Slack: redirect `https://outbox.anshumsingla.tech/api/integrations/slack/callback`.
6. **Start it**: `docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build`, then open `https://outbox.anshumsingla.tech`.

The rest of this guide explains each step and how to operate the server.

## Server size: measured memory

Measured with the real production stack running idle (Docker Desktop on Windows, so treat as approximate; load adds more):

| Container | Elasticsearch heap 512 MB (default) | Heap 256 MB |
|---|---|---|
| elasticsearch | 1012 MiB | 759 MiB |
| api | 129 MiB | 129 MiB |
| worker | 115 MiB | 115 MiB |
| postgres | 38 MiB | 39 MiB |
| caddy | 14 MiB | 14 MiB |
| redis | 6 MiB | 5 MiB |
| **stack total** | **about 1,310 MiB** | **about 1,060 MiB** |

Add roughly 300 to 400 MiB for Docker itself and the operating system.

| Server RAM | Verdict |
|---|---|
| **4 GB** | Comfortable. The default. |
| **2 GB** | Works if you set `ES_JAVA_OPTS=-Xms256m -Xmx256m` and `WORKER_CONCURRENCY=3` in `.env.prod` and keep the 2 GB swap that `bootstrap.sh` creates. Memory was measured, not load-tested. |
| **1 GB** | Not recommended. The stack alone needs more than the whole machine, so the kernel would swap constantly. Elasticsearch's heap getting swapped causes long pauses, which can make a worker miss its job-lock renewal; the stalled-job handler then marks that email FAILED ("interrupted"). Building the images on the server (`npm ci`, the Vite build) can also run out of memory, and burstable 1 GB VMs have very little sustained CPU. |

## 1. What you need

| Need | Notes |
|---|---|
| A Linux server with **4 GB RAM**, 2 vCPU, 20 GB disk | Elasticsearch alone wants about 1 GB. Hetzner CX22 (about 4 EUR a month) or any 4 GB VPS works. Oracle Cloud's Always Free ARM instance also works and costs nothing, but capacity is often unavailable. |
| A **domain name** with an A record pointing at the server | Needed for HTTPS, and Google and Slack only accept HTTPS redirect URLs. A cheap domain or a free subdomain you control is fine. A bare IP address will not work for OAuth. |
| Your Google and Slack OAuth apps | The same ones you already use, with two new redirect URLs (step 4). |

Outbound access to the internet is required: Ethereal SMTP (port 587), `api.nodemailer.com` (creating sender mailboxes), Google and Slack.

## 2. Prepare the server (once)

1. Create an Ubuntu 24.04 server. Open the firewall for **22, 80 and 443** only.
2. Point your domain's **A record** at the server's IP and wait until `ping outbox.anshumsingla.tech` shows that IP.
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
curl https://outbox.anshumsingla.tech/health        # {"ok":true}
```

Open `https://outbox.anshumsingla.tech` and you should see the login page.

## 4. Register the redirect URLs (replaces the tunnel)

- **Google Cloud Console**, your OAuth client: add the authorized JavaScript origin `https://outbox.anshumsingla.tech` and the authorized redirect URI `https://outbox.anshumsingla.tech/api/auth/google/callback`. If the consent screen asks for it, add your domain under *Authorized domains*. While the app is in Testing mode, add the Google accounts that will log in as test users, or publish the app.
- **Slack app, OAuth & Permissions**: add the redirect URL `https://outbox.anshumsingla.tech/api/integrations/slack/callback`.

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
| Google says `redirect_uri_mismatch` | The URI in the console is not exactly `https://outbox.anshumsingla.tech/api/auth/google/callback`. |
| Login works but you are sent back to the login page | `PUBLIC_URL` does not match the address you open in the browser. |
| Emails stay "Sending" or fail | The server blocks outbound SMTP to Ethereal (port 587). Check `dc logs worker`. |

## Using an Azure VM (works with the same commands)

An Azure virtual machine is just a Linux server, so everything above applies unchanged.

1. **Create a resource > Virtual machine.** Image: **Ubuntu Server 24.04 LTS**. Size: **Standard_B2s** (2 vCPU, 4 GiB). Authentication: SSH public key. Pick any region your subscription allows (student subscriptions limit the choices).
2. **Inbound ports** in the wizard: tick **SSH (22), HTTP (80) and HTTPS (443)**. These are the only ones the app needs.
3. After it is created, open the VM's public IP resource and make sure the assignment is **Static**, so the DNS record never goes stale.
4. Add the DNS A record for `outbox` pointing at that IP, SSH in as the admin user, and continue with step 3 of the quick start (`sudo bash deploy/bootstrap.sh ...`).
5. To save credit while you are not using it, **Stop** the VM in the portal (deallocated VMs are not billed for compute; the disk still costs a little). Start it again and run `docker compose ... up -d`; data on the disk is kept.

Azure blocks outbound port 25, but this app only uses 587 (Ethereal), so sending is unaffected. With Azure for Students the credit is about $100, which covers roughly two to three months of a B2s.

## 8. Why not Vercel, Render, Railway or Fly

**Vercel** runs short-lived serverless functions only: it cannot keep the BullMQ worker running, and it offers no Redis, Postgres or Elasticsearch. It could serve the static React build, but you would still need a server for everything else, so there is no benefit. **Render, Railway and Fly** can run the containers, but this app has three needs that fit badly:

1. **Shared disk.** The API writes attachments and the worker reads them. Separate services do not share a filesystem, so sending an email with an attachment would fail unless you add object storage (S3) first.
2. **Redis persistence.** Scheduled emails are delayed jobs in Redis. The managed free Redis tiers usually do not persist reliably, which breaks the restart guarantee.
3. **Elasticsearch** is not offered for free, and the brief requires it (without it, search silently falls back to the database).

## 9. What was verified

The production stack was built and run locally with the same compose file, using `SITE_ADDRESS=localhost` (Caddy's self-signed certificate): all four images build (including the full React build), migrations apply, only ports 80 and 443 are published, Redis refuses unauthenticated access, the session cookie is `Secure; HttpOnly; SameSite=Lax`, an ordinary user gets 403 on `/admin/queues`, and an email with an attachment was scheduled, picked up by the worker, and sent through Ethereal.

**Not verified:** a real server, a real Let's Encrypt certificate, ARM hosts, and the Google and Slack redirects on a public domain (they need your accounts and domain).
