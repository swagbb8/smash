# Monitoring and alerting

## Endpoints
| URL | Meaning | Use it for |
| --- | --- | --- |
| `GET /api/health` | Process is up. No database access, so a database outage never makes the platform restart a healthy web process. Returns `{status, time, uptimeSeconds, version}`. | Platform liveness checks (Docker `HEALTHCHECK`, Fly/Railway health checks). |
| `GET /api/ready` | 200 only when the database answers, all migrations are applied, `SECRETS_KEY` is valid and the production config rules pass; otherwise 503. Body lists `ok`/`fail` per check and no error text. | External uptime monitor, load balancer readiness. |

## What to set up (all optional, none created for you)
1. **Uptime monitor** on `https://YOUR-SITE/api/ready` every 1 to 5 minutes (UptimeRobot, Better Stack, Pingdom...). Check the vendor's free-tier terms: some free plans exclude commercial use (see COST_PLAN.md).
2. **Dead-man's switches** (healthchecks.io style, a URL that alerts when it is *not* called): put one URL in `HEALTHCHECK_WORKER_URL` (the worker pings it every 30 s while alive), `HEALTHCHECK_BACKUP_URL` and `HEALTHCHECK_RESTORE_URL`. This catches the case where the worker or the backup timer silently stops, which an HTTP check cannot see.
3. **Error push:** set `ERROR_WEBHOOK_URL` to an https endpoint that accepts `{"text": "..."}` (Slack incoming webhook, Discord webhook with `content`, ntfy). A new error type notifies immediately, a repeating one at most every 30 minutes.

## Logs
Every process writes one JSON object per line (`ts`, `level`, `service`, `msg`, plus fields). Secrets are redacted by key name (password, token, secret, apiKey, authorization, cookie...) and by value pattern (Stripe keys, webhook secrets, bearer tokens, database URLs with passwords).
`LOG_LEVEL=debug|info|warn|error`. Where to read them: `journalctl -u smash-worker -o cat | jq .`, `docker compose logs -f web worker`, Netlify function logs, `fly logs`.

## Error capture
- Uncaught server errors (pages, route handlers, server actions) reach `onRequestError` in `src/instrumentation.ts`.
- Worker job failures, cron failures and unhandled rejections call `captureError` (`src/lib/ops/errors.ts`): logged as JSON and stored in `ErrorEvent`, de-duplicated by fingerprint (numbers in messages are ignored), reopened if a resolved error recurs. Capturing never throws.
- To add Sentry or similar later, call its SDK inside `captureError` and `onRequestError`; the hook points are already the single choke points.

## Admin alert page: `/admin/alerts`
Computed from stored facts every time it opens: unsafe configuration, emergency shutdown, unresolved errors in the last 24 h, worker heartbeat staleness (more than 10 minutes), no automation job run in 30 minutes, no successful backup in 26 hours or a failed one, no restore test in 35 days, failed webhooks, suppliers whose connection test fails. "Act now / Look soon / FYI" labels; errors can be marked resolved.
Honest limits: on a serverless-only deployment there is no worker heartbeat, so the page falls back to the last `job.*` audit entry and says so. The page does not page you: pair it with an external monitor and `ERROR_WEBHOOK_URL`.

## Suggested response times
Critical alert (shutdown, worker stopped, no backup 26 h): same day. Errors: review the page weekly or when `ERROR_WEBHOOK_URL` fires.
