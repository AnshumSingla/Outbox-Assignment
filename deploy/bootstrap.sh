#!/usr/bin/env bash
# One-time setup for a fresh Ubuntu 22.04 / 24.04 server. Run as root from the repo folder:
#
#   sudo bash deploy/bootstrap.sh outbox.anshumsingla.tech
#
# It installs Docker, adds swap (Elasticsearch is memory hungry), enables a firewall that only allows
# SSH, HTTP and HTTPS, turns on automatic security updates, creates .env.prod with freshly generated
# secrets, and checks that DNS already points at this server. It does NOT start the app, so you can
# add your Google and Slack credentials first. Safe to run again: it never overwrites an existing .env.prod.
#
#   bash deploy/bootstrap.sh <host> --env-only    only (re)create .env.prod, skip the system changes
set -euo pipefail

HOST="${1:-}"
[ -n "$HOST" ] || { echo "usage: bootstrap.sh <hostname> [--env-only]"; exit 1; }
ENV_ONLY="${2:-}"
cd "$(dirname "$0")/.."

say() { printf '\n==> %s\n' "$*"; }

if [ "$ENV_ONLY" != "--env-only" ]; then
  [ "$(id -u)" = 0 ] || { echo "Run as root: sudo bash deploy/bootstrap.sh $HOST"; exit 1; }

  say "Docker"
  if command -v docker >/dev/null 2>&1; then echo "already installed"; else curl -fsSL https://get.docker.com | sh; fi

  say "2 GB swap (skipped if swap already exists)"
  if [ -z "$(swapon --show --noheadings)" ]; then
    fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
    grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
    echo "swap enabled"
  else
    echo "swap already present"
  fi

  say "Firewall (SSH, HTTP, HTTPS only)"
  if command -v ufw >/dev/null 2>&1; then
    ufw allow 22/tcp >/dev/null && ufw allow 80/tcp >/dev/null && ufw allow 443/tcp >/dev/null
    ufw --force enable >/dev/null && ufw status | head -8
  else
    echo "ufw not installed; make sure your provider's firewall allows only 22, 80 and 443"
  fi

  say "Automatic security updates"
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq unattended-upgrades >/dev/null && echo "enabled"
fi

say "Environment file"
if [ -f .env.prod ]; then
  echo ".env.prod already exists, leaving it untouched"
else
  cp .env.prod.example .env.prod
  secret() { openssl rand -hex 32; }
  sed -i "s|^SITE_ADDRESS=.*|SITE_ADDRESS=${HOST}|"       .env.prod
  sed -i "s|^PUBLIC_URL=.*|PUBLIC_URL=https://${HOST}|"     .env.prod
  for key in POSTGRES_PASSWORD REDIS_PASSWORD SESSION_SECRET APP_SECRET; do
    sed -i "s|^${key}=.*|${key}=$(secret)|" .env.prod
  done
  chmod 600 .env.prod
  echo "created .env.prod with generated secrets (mode 600)"
fi

if [ "$ENV_ONLY" != "--env-only" ]; then
  say "DNS check"
  MY_IP="$(curl -fsS https://api.ipify.org || true)"
  DNS_IP="$(getent ahostsv4 "$HOST" 2>/dev/null | awk '{print $1; exit}' || true)"
  echo "this server : ${MY_IP:-unknown}"
  echo "$HOST : ${DNS_IP:-no record yet}"
  if [ -n "$MY_IP" ] && [ "$MY_IP" = "$DNS_IP" ]; then
    echo "DNS is correct."
  else
    echo "WARNING: DNS does not point at this server yet. Add an A record for $HOST -> ${MY_IP:-the IP of this server}"
    echo "and wait until it resolves BEFORE starting the app, otherwise the HTTPS certificate request fails."
  fi
fi

cat <<EOF

Next:
  1. nano .env.prod     -> add GOOGLE_CLIENT_ID/SECRET, SLACK_CLIENT_ID/SECRET, and ADMIN_EMAILS (your login email)
  2. docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
  3. curl https://${HOST}/health
EOF
