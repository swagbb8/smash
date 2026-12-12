# Deployment runbook

Nothing here has been run against a real host. It records what exists in the repo and what was verified locally.
**Do not deploy publicly, buy anything, or enter live payment keys until you decide to launch.** The in-app launch gate is `/admin/setup`.

## What is in the repo

| File | Purpose | Verified how |
| --- | --- | --- |
| `netlify.toml` | Build (`prisma generate` + `next build`), Prisma engine bundling, no-store API headers | TOML parses; **not deployed to Netlify** |
| `netlify/functions/cron-tick.mjs` | Scheduled function (every 5 min) that fires `/api/cron?mode=due` (each job runs on its own schedule) | `node --check`; **not run on Netlify** |
| `Dockerfile` | One image for web and worker | **Not built** (no Docker daemon in the build environment) |
| `docker-compose.yml` | db + migrate + web + worker (+ `backup` profile) | `docker compose config` passes; **not started** |
| `deploy/systemd/*` | web, worker, backup and restore-test units and timers | `systemd-analyze verify` (only "binary not at this path" notes, adjust `ExecStart` paths) |
| `deploy/cron/smash.crontab` | cron alternative to the timers | not installed |
| `.env.example` | Every variable, with the boot rules | `scripts/check-env.ts` run against it |
| `scripts/check-env.ts` | Validates an env file with the production rules | run locally |
| `scripts/backup.sh`, `scripts/restore-test.sh`, `scripts/backup-selftest.sh` | Backups (see BACKUPS.md) | run for real, see BACKUPS.md |

## Boot safety

The web app (`src/instrumentation.ts`) and the worker (`scripts/worker.ts`) **refuse to start in production** when:
- `SECRETS_KEY` is missing or not 32 bytes of base64;
- `ADMIN_PASSWORD` is missing, starts with `change-me`, is a well-known password, or is under 12 characters;
- `STRIPE_SECRET_KEY` is a live key (`sk_live_`/`rk_live_`) and `ALLOW_LIVE_STRIPE` is not exactly `true`;
- `DATABASE_URL` is not `postgresql://`, or `NEXT_PUBLIC_SITE_URL` is plain `http://` on a non-local host.

Verified locally: `ADMIN_PASSWORD=change-me-locally next start` and `STRIPE_SECRET_KEY=sk_live_... next start` both log the reason and exit with code 1.
Warnings (not blockers) are logged for a missing `CRON_SECRET`, `NEXT_PUBLIC_SITE_URL`, webhook secret, or `STORE_MODE`.
`next build` does not run the check, so CI builds do not need production secrets.

## Option 1: Netlify web + managed database + worker elsewhere

1. **Database.** Create a Postgres (Supabase, Neon or Railway; see COST_PLAN.md). Netlify functions are short-lived, so give the web app the **pooled** connection string
   (Neon pooled host, or Supabase pooler on port 6543 with `?pgbouncer=true&connection_limit=1`) and keep the direct string for migrations.
2. **Secrets.** In Netlify, Site configuration, Environment variables: `DATABASE_URL` (pooled), `SECRETS_KEY`, `ADMIN_PASSWORD`, `NEXT_PUBLIC_SITE_URL`, `STORE_MODE=production`, `CRON_SECRET` (32+ chars). Leave `STRIPE_*` and `ALLOW_LIVE_STRIPE` empty for now: the setup wizard stores test keys encrypted.
   Generate `SECRETS_KEY` once (`node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`) and **store a copy outside Netlify and outside the database backups**.
3. **Check the file first:** `npx tsx scripts/check-env.ts path/to/your.env` (paste the same values into a temporary local file; delete it afterwards).
4. **Migrate** from your own machine, against the direct URL: `DATABASE_URL=<direct url> npx prisma migrate deploy`. The Netlify build deliberately does not migrate.
5. **Connect the repo** in Netlify (this is the first public deploy step: do it only when you have decided). Build settings come from `netlify.toml`.
6. **Worker.** Pick one: Fly.io (`fly launch --no-deploy`, set the same secrets with `fly secrets set`, process command `npx tsx scripts/worker.ts`, 512 MB), Railway (deploy this repo, start command the same), or the Docker image on any VPS (`docker compose up -d worker`).
   The worker needs the same `DATABASE_URL` (a direct or session-mode string is better than a transaction pooler for long jobs), `SECRETS_KEY` and `ADMIN_PASSWORD` (the boot check applies to it too).
7. **Stripe (test mode).** Open `https://YOUR-SITE/admin/setup`, follow steps 2 to 7. Webhook endpoint: `https://YOUR-SITE/api/stripe/webhook`.
8. **Backups.** Run `scripts/backup.sh` on any machine that can reach the database (pg_dump 16+), schedule it (BACKUPS.md). Managed databases also have their own backups: confirm the retention in the provider's dashboard, but still keep your own encrypted copy.
9. **Uptime.** Add the checks in MONITORING.md.

## Option 2: everything on one VPS with Docker Compose

```bash
git clone <repo> /opt/smash && cd /opt/smash
cp .env.example .env            # fill POSTGRES_PASSWORD, SECRETS_KEY, ADMIN_PASSWORD, NEXT_PUBLIC_SITE_URL, ...
npx tsx scripts/check-env.ts .env   # or run it on your laptop with the same values
docker compose up -d --build
docker compose --profile backup up -d     # nightly backups into ./backups
docker compose ps; curl -s localhost:3000/api/ready
```
The web port is bound to `127.0.0.1:3000`. Put a TLS proxy in front (Caddy: `your-domain { reverse_proxy localhost:3000 }` handles certificates automatically).
`NEXT_PUBLIC_*` values are build-time: change them and run `docker compose build web`.

## Option 3: VPS with systemd (no Docker)

```bash
useradd --system --create-home --shell /usr/sbin/nologin smash
git clone <repo> /opt/smash && cd /opt/smash && npm ci && npx prisma generate && npm run build
install -d -m 750 -o root -g smash /etc/smash && cp .env.example /etc/smash/smash.env && chmod 640 /etc/smash/smash.env   # edit it
cp deploy/systemd/* /etc/systemd/system/ && systemctl daemon-reload
# Check `which npm npx` and fix ExecStart paths in the units if they differ from /usr/bin.
npx prisma migrate deploy
systemctl enable --now smash-web smash-worker smash-backup.timer smash-restore-test.timer
journalctl -u smash-web -f          # JSON log lines
```
Units restart on failure but stop after 5 failures in 2 minutes, so an unsafe configuration does not loop forever.

## Launch day (owner only)
1. `/admin/setup`, Launch step: every item green for your mode.
2. Test mode first: test card `4242 4242 4242 4242`, confirm the signed webhook shows as delivered.
3. Going live needs, **all** of: a live key pasted in the wizard with its live tick box; `ALLOW_LIVE_STRIPE=true` set on the host; the two typed confirmations on the Launch step.
   Until then live payments and supplier orders stay off. "Revoke authorisation" turns both off again.

## Google Cloud Run (planned launch host)

`deploy/cloudrun/setup.sh` does the whole setup from Google Cloud Shell, which works in Safari on an iPhone:
open https://shell.cloud.google.com/?show=terminal and paste
`git clone https://github.com/swagbb8/smash && cd smash && bash deploy/cloudrun/setup.sh`.

- Uses the existing Dockerfile and the existing Neon database (no new database).
- Secrets go to Secret Manager; the script reads them without echoing and never writes them to disk.
- min instances 0 (scales to zero, so the first visit after a quiet spell is slower), max 2, concurrency 40, 300 s timeout.
- One Cloud Scheduler job calls `POST /api/cron?mode=due` every 5 minutes with the CRON_SECRET bearer token.
  Jobs and supplier orders keep their state in the database (leases, idempotency keys, payment status), so a run that
  is cut off is picked up by the next one. Cloud Tasks is not needed for this load; add it if order volume grows.
- Nightly imports and tests stay on GitHub Actions (free for this public repository).
- Google's free tier is not a guarantee: set the $5 budget alert the script prints.
