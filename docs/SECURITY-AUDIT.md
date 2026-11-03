# Security review

The project was reviewed with the [cloudflare/security-audit-skill](https://github.com/cloudflare/security-audit-skill) workflow (reconnaissance, parallel hunters, independent verifiers, schema-validated findings), then hardened and re-tested. The full artifacts (report, ledger, `findings.json`) are kept outside the repository.

**Scope and honesty.** `quick` profile: coarse coverage units, one hunter wave, one critic pass, **source review only** (no target code was executed during the audit), commit `9c9b304`. It is a partial pass, not a clean bill of health. Two units were deferred: the password endpoints' own resilience and the operator scripts.

## What was found and what changed

| # | Finding | Result | Fix | Regression test |
|---|---|---|---|---|
| 1 | Queue dashboard (`/admin/queues`) open to every registered user, with write access to all users' queues | confirmed (medium) | operator-only via `ADMIN_EMAILS`, fails closed | `app.security.test.ts` |
| 2 | Google sign-in adopted an account that someone else pre-registered with a password | confirmed (medium) | never link a Google identity to an account that has a password or another Google id; require verified email | `google.link.test.ts` |
| 3 | Email regex backtracked quadratically (pre-login DoS). Measured: 9.7, 39, 159, 623 ms for n = 5k, 10k, 20k, 40k; about 6 min per 1 MB body | lead | linear pattern, length cap before the regex, tokenised extraction, 10 KB cap on `/api/auth` | `schemas.test.ts`, `app.security.test.ts` |
| 4 | Worker enforced the schedule only through the queue delay | lead | worker re-delays any job that runs before the persisted `scheduledAt` | `sendEmail.processor.test.ts` |
| 5 | One account could monopolise the shared sender quota | lead | per-account cap on waiting emails (bounds the damage; **not** fair-share scheduling) | `campaigns.service.test.ts` |
| 6 | Uploads never reclaimed, no per-account cap | lead | per-account attachment quota (files are still not reclaimed, because sent mail keeps its attachments) | `campaigns.service.test.ts` |

Also fixed from the hunters' notes: login/sign-up rate limiting, equal-cost login for unknown emails, a database error after SMTP accepted a message could trigger a duplicate send, an in-flight send could overwrite a cancellation, raw SMTP errors were shown to users, Multer limits and error mapping, array query parameters crashing the Slack callback, `?archived=false` meaning true, framing and sniffing headers.

## Known gaps

- No email verification at sign-up and sign-up still reveals whether an address is registered (409).
- No Content-Security-Policy (the dev server is Vite and production serving is not defined here); Google Fonts load without SRI.
- Slack OAuth `state` is a 10-minute bearer token that is not single-use, and one key serves both AES-GCM and HMAC.
- A send that outlives its 30 s sender lease can clobber the next job's lease.
- Redis, Elasticsearch and Postgres rely on loopback binding; set `NODE_ENV=production` behind a TLS proxy so the session cookie is `Secure`.
- Tunnelling the whole API (the README's Slack step) makes sign-up public; the queue board is now operator-only, but prefer a staging host.
- Dependencies were not checked against advisories (registry offline): run `npm audit`.
