# SMASH Market — automated dropshipping storefront

Next.js 16 · TypeScript · PostgreSQL (Prisma) · Stripe Checkout (test mode) · Vitest

> **Status: development build, not published.** Nothing is live. Payments are test-mode only, and no supplier
> orders can be submitted until you switch on the owner authorisation in the dashboard.

## Quick start (local)

```bash
# 1. PostgreSQL 16 running locally, with the role/database from .env (see below)
cp .env.example .env.local            # then edit secrets
echo 'DATABASE_URL="postgresql://smash:smash_dev@localhost:5432/smash_market?schema=public"' > .env
npx prisma migrate deploy             # apply migrations
npm run seed -- 300                   # load 300 SANDBOX (mock) products through the real import pipeline
npm run dev                           # http://localhost:3000
```

Owner dashboard: `http://localhost:3000/admin/login` (password = `ADMIN_PASSWORD` in `.env.local`).

Tests (run against a separate database, never dev data):

```bash
npm test          # 30 tests: CJ client, pricing, eligibility, spend gates, DB lifecycle, storefront
npm run typecheck
npm run build
```

## Configuration

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string (dev: local; production: hosted). |
| `STRIPE_SECRET_KEY` | `sk_test_…` for test mode. Live keys (`sk_live_…`) are refused unless the owner enables live checkout in the dashboard. |
| `STRIPE_WEBHOOK_SECRET` | `whsec_…` from `stripe listen` or the Stripe dashboard. Required to accept payments. |
| `NEXT_PUBLIC_SITE_URL` | Public URL used for Checkout return links. |
| `CJ_API_KEY` | CJdropshipping API key. Empty = CJ adapter inactive (the mock supplier is used instead). |
| `CJ_REQUESTS_PER_SECOND` | Match your CJ sales level (1–6). Default 1. |
| `CRON_SECRET` | Bearer token for `/api/cron`, **32+ characters** (`openssl rand -hex 32`). Required to run automation from a remote scheduler. |
| `AUTOMATION_MAX_CONCURRENCY`, `RATE_<CODE>_PER_MIN`, `WORKER_POLL_MS`, `WORKER_SHUTDOWN_GRACE_MS` | Optional automation tuning (defaults 3, see Automation, 5000, 60000). |
| `SECRETS_KEY` | 32-byte base64 key that encrypts supplier credentials at rest. Generate once, keep in the host's secret store, and back it up separately. Without it, credentials cannot be saved. |
| `STORE_MODE` | Set to `production` on the live host. Hides sandbox (MOCK) products from search, product pages, wishlists, cart and checkout. |
| `ADMIN_PASSWORD` | Owner dashboard password. The default `change-me-locally` is refused in production. |
| `NEXT_PUBLIC_BRAND_NAME`, `…_LOGO_TEXT`, `…_LOGO_URL`, `…_TAGLINE`, `…_PRIMARY`, `…_ACCENT`, `NEXT_PUBLIC_SUPPORT_EMAIL` | Rebrand without code changes. Defaults are in `src/config/brand.ts`. |

### Placeholders that need your input

- **CJdropshipping API key** — create an account, then set `CJ_API_KEY`.
- **Stripe test keys and webhook secret** — from the Stripe dashboard (test mode).
- **Hosted PostgreSQL** — any provider (Neon, Supabase, Netlify DB, RDS). Set `DATABASE_URL` and run `npx prisma migrate deploy`.
- **Business details** — legal name, registration, tax registration, returns/shipping policy text, support address.
- **Brand assets** — logo, colours, final name (currently "SMASH Market", temporary).

## Architecture

```
src/
  config/brand.ts            single source of branding
  lib/supplier/
    types.ts                 SupplierAdapter contract (every supplier implements this)
    registry.ts              modular registration; a supplier is active only if credentials + DB flag are set
    cj/client.ts             CJ HTTP client: token lifecycle, 1-req/s throttle, error envelopes
    cj/adapter.ts            CJ mapping (verified endpoints only; tracking/cancel throw until verified)
    mock/                    sandbox supplier + deterministic mock catalogue (clearly labelled MOCK)
    matrix.ts                supplier research matrix (researched ≠ integrated)
  lib/commerce/
    pricing.ts               target-margin pricing, fees, .99 price points, profit estimate
    catalog-rules.ts         eligibility (counterfeit, restricted, recall, image, stock, profit, delivery), dedupe
    controls.ts              emergency shutdown, live-mode gate, supplier-order authorisation, spend caps
  lib/automation/
    import.ts                discover → freight → price → eligibility → dedupe → publish (per-product isolation)
    sync.ts                  refresh stock and cost, unpublish unavailable/unsafe/unprofitable listings
    fulfillment.ts           route to cheapest reliable supplier; gated, idempotent submission; tracking sync
    reports.ts               revenue, refunds, supplier cost, fees, net operating profit, best sellers, reliability
  lib/payments/              Stripe test-mode guard, server-side pricing, pending → paid order lifecycle
  lib/storefront/            cart, wishlist, paged product search (no full-catalogue loads)
  app/                       storefront pages, Stripe webhook, cron endpoint, owner dashboard
prisma/schema.prisma         PostgreSQL schema (products, variants, listings, orders, supplier orders, controls, audit)
```

### Key safety properties (enforced in code and tested)

- **Prices come from the database.** The browser never supplies a price; checkout recomputes totals.
- **Only verified buyers can review**, and only after a shipped or delivered order line exists.
- **Supplier submission is idempotent.** A `SupplierOrder` row keyed `orderId:supplier` is written before the supplier call, so retries cannot create a second supplier order. Tested.
- **Spend gates:** supplier orders need owner authorisation, a per-order cap and a daily cap; a cap of $0 blocks spending. Tested.
- **Emergency shutdown** blocks checkout, supplier orders and the automation cycle.
- **Failure isolation:** each supplier's import, sync and fulfilment runs independently. A broken supplier is reported and skipped. Tested.
- **Stripe webhooks are signature-verified**; replayed `checkout.session.completed` events do not change order state. Tested.
- **Unsafe products are excluded before publishing**: counterfeit-looking titles, restricted terms, supplier-flagged restricted or recalled items, missing images, out-of-stock items, slow delivery, and unprofitable margins.

## Integrations: what is real and what is not

| Integration | Status | Evidence |
| --- | --- | --- |
| **Mock supplier (sandbox)** | Working, for testing only | Full pipeline tested. Never a real supplier. |
| **CJdropshipping** | Adapter built, **not connected to a live account** | Verified from docs: API-key auth → 180-day tokens, product list/detail, freight calculation, `createOrderV2` (uses `payType=3`, create without charging balance). **Unverified:** the success-code and token-expiry field names (assumed, check on first live call); order tracking; cancellation; webhooks. Tracking and cancel throw until confirmed. |
| Printful, Printify, BigBuy, Supliful | Adapters built from official docs, **fixtures only, untested against live APIs** | Catalogue (resumable), freight, order (draft/hold/refuse by default), tracking, cancel. Status becomes Verified only after your own Test connection passes. See `docs/suppliers/README.md`. |
| Generic feed | Working, tested | CSV/JSON/XML with a field-mapping screen. |
| Spocket, Syncee, Zendrop, Doba, Eprolo, Faire, Trendsi, AliExpress | **Researched, not built** | No public API docs, or the API is private/for brands. None are presented as integrations (`docs/suppliers/research-notes.md`). |

## Scaling notes (100k → 1M+ listings)

- Import, sync and fulfilment run in **batches per supplier**; nothing loads the whole catalogue.
- Storefront queries are **paged** (max 48 per page) with indexed ordering (`trendScore`, `createdAt`, `discountPercent`).
- **Next step before 1M rows:** replace the `contains` title search with a Postgres `tsvector` column and GIN index, and add a trigram index for typo tolerance. The current search is correct but will be slow at that size.
- Discovery resumes from a stored cursor and sync rotates oldest-first in batches, so no run needs to cover the whole catalogue.

## Deployment (not done)

Full runbook, cost plan, backups and monitoring: `docs/deploy/` (COST_PLAN.md, DEPLOY.md, BACKUPS.md, MONITORING.md). Guided owner setup: `/admin/setup`. Health: `/api/health`, `/api/ready`. Production boot refuses unsafe configuration (live Stripe key without `ALLOW_LIVE_STRIPE=true`, missing `SECRETS_KEY`, weak admin password). The short list below predates that.

Do not deploy until you have reviewed the test-mode flow end to end.

1. Create a hosted PostgreSQL database and set `DATABASE_URL`.
2. Set all production environment variables in the host's settings (not in files). Use a strong `ADMIN_PASSWORD` and a random `CRON_SECRET`.
3. Create a Stripe webhook endpoint at `https://<your-site>/api/stripe/webhook` for `checkout.session.completed` and `checkout.session.expired`, and set `STRIPE_WEBHOOK_SECRET`.
4. Run `npx prisma migrate deploy` against the production database.
5. Drive automation: run the worker on an always-on host, or schedule `POST https://<your-site>/api/cron?mode=due` with `Authorization: Bearer $CRON_SECRET` every 1-5 minutes (see Automation).
6. Keep live checkout and supplier orders **off** in the dashboard until you have authorised each one.

The app is a standard Next.js app and can be hosted on Netlify, which you use for other projects. Set the environment variables in Netlify's site settings. Your local database isn't reachable from Netlify, so `DATABASE_URL` must point at a hosted PostgreSQL instance. I haven't tested a Netlify deployment yet.

## Known gaps

- Product reviews: the server action is implemented and the verified-buyer rule is tested, but there is no review form on the product page yet.
- Account sign-in: the storefront uses an anonymous visitor cookie for carts and wishlists. Customer accounts and saved addresses are not built.
- Discount engine: products have a `discountPercent` field, but there is no coupon system yet.
- Trending and recommendations: `trendScore` is stored but never updated, so the "trending" order is currently arbitrary. Recommendations are not built.
- Automatic supplier discovery: the import uses a keyword list you set in the dashboard. Automatic category discovery depends on the CJ endpoints being verified.
- Pricing policy is edited in code (`DEFAULT_POLICY`), not in the dashboard yet.
- Refunds use the Stripe refund API and are not tested against a live Stripe account. Test them with `stripe trigger` once keys are set.
- Shipping address for supplier orders is taken from Stripe Checkout and is not validated before submission.
- Tax: three modes, chosen in Admin > Shipping & tax: off (default), your own state rate table (no rates are pre-filled), or Stripe Tax (needs Stripe Tax enabled in your Stripe account; untested against live Stripe). Confirm rates and registrations with a tax professional before launch.
- Shipping: weight tiers and supplier freight replace the flat $5.99 only where weight and freight data exist; shipping weight is stored only for variants imported after this change.
- Returns, cancellations, supplier claims and the support inbox are in Admin (Returns & cancellations, Supplier claims, Support inbox). Replies are recorded but not emailed until the notifications worker connects `setSupportNotifier`. Refunds remain Stripe test mode only.


## Compliance (engineering controls, not legal advice)

Every product passes a compliance evaluation before it can be sold; `Product.complianceStatus` must be `CLEARED`
(checked by the storefront visibility rule, the publish button and fulfilment). See [docs/compliance/README.md](docs/compliance/README.md).

- **Departments**: 15 departments with subcategories, seeded by `seedTaxonomy()` (run by `scripts/seed.ts`). Supplier
  categories map through built-in aliases or the owner's mapping; unknown ones wait in the unmapped queue
  (/admin/compliance/categories) and their products are held.
- **Ingestible gate**: food, supplements, energy drinks and pet food need ingredients, allergens, a facts panel, net
  quantity, manufacturer/importer, the supplement disclaimer, a caffeine statement and a reviewed age flag. Missing data
  holds the product in the review queue (/admin/compliance).
- **Never-sell list**: weapons, ammunition, tobacco/vape, alcohol, prescription drugs, SARMs and unapproved drug
  ingredients, disease claims and recall flags are hard blocks; counterfeit/brand/knife/hazmat/medical-device terms need
  an audited owner override.
- **Recalls**: job `recalls` reads openFDA food/drug/device enforcement and CPSC recalls, quarantines matches and
  notifies the owner. Optional `OPENFDA_API_KEY` raises the openFDA daily limit. `RECALL_FEEDS=off` disables live calls
  (the test config sets it).
- **Owner / legal actions**: [docs/compliance/OWNER_LEGAL_REVIEW.md](docs/compliance/OWNER_LEGAL_REVIEW.md);
  tax plan: [docs/compliance/TAX_INTEGRATION.md](docs/compliance/TAX_INTEGRATION.md).

## Automation (24/7, no browser or Claude needed)

Jobs: `fulfil` (2 min), `retry` (2 min), `sync` (15 min), `tracking` (30 min), `reprice` (1 h), `discover` (6 h), `watchdog` (5 min).

How it stays reliable (all state is in PostgreSQL, so a restart loses nothing):

- **Leases.** Each job has one lease row. It is taken atomically (Postgres advisory lock), so two processes can never run the same job, and at most `AUTOMATION_MAX_CONCURRENCY` (default 3) different jobs run at once. A running job renews its lease every third of the lease time. If the process dies, the lease expires, the run is marked `ABANDONED`, counted as a failure, an alert is raised, and the next caller runs the job again. Jobs are idempotent (upserts, idempotency keys), so re-running is safe.
- **Retries.** A failed job is retried with exponential backoff and jitter (30 s base, doubling, capped; discover uses 2 min base). After 3 consecutive failures an alert is opened; after 6 the job is **dead-lettered**: automatic runs stop until you press "Retry dead job" in the admin. A partial failure (one supplier down) is reported in the run result but does not count as a job failure; a total failure does.
- **Discovery cursor.** `discover` stores the next page per supplier and keyword after every page and resumes there. A finished pass is not repeated for 7 days. `sync` refreshes the oldest-checked listings first, in batches of 200 within a time budget, so any catalogue size is covered in rotation without loading it all.
- **Rate budget.** Supplier read calls (search, product, freight, tracking) draw from a per-supplier budget shared by every process. Defaults: CJ = `CJ_REQUESTS_PER_SECOND` x 60 per minute, others 600 per minute; override with `RATE_<CODE>_PER_MIN`. Order creation is never delayed.
- **Stuck-order detector** (`watchdog`): paid orders with no supplier order after 30 min, supplier orders left `PENDING` over 15 min, orders unshipped after 5 days, and submissions that failed all retries each raise one alert. It only reads and alerts; it never submits an order. The watchdog also recovers dead leases and prunes old history.
- **Kill switch.** The Automation page's "Stop everything now" sets the emergency shutdown flag: every job (and checkout, and supplier orders) stops; only the read-only watchdog keeps running.

- **Per-supplier dead letter.** Within discover and sync each supplier has its own failure streak and backoff; a supplier that keeps failing is stopped for that job only (alert, "Retry" on the Automation page) while the others carry on. The whole job is only dead-lettered when every supplier fails.
- **Manual supplier buttons** (Supplier tools) go through the same rate budget, discovery cursor and a lease, so clicks cannot exceed a supplier's limit or run an import twice at once.
- **Limits** (Automation page, all changes logged): max supplier spend per day and per order, max orders sent to suppliers per hour, max price change per reprice run, max new products per day, job on/off switches. Defaults: $100/day, $50/order, 5 orders/hour, 15%, 500 products. An order over a limit becomes `AWAITING_APPROVAL` (nothing is sent) with an alert; you approve it on the Automation page. The hard caps and authorisation in Settings still apply on top: the stricter wins, and approval alone never spends money. The new-product limit does not apply to the sandbox (MOCK) supplier.
- **Auto-hide.** When the reprice job would need a larger change than the limit and the current price cannot earn the minimum profit, the product is hidden from sale with the reason recorded and an alert; "Re-enable" on the Automation page puts it back (the next reprice hides it again if it is still unprofitable).
- **Supplier reliability.** Score 0-100 from API error rate (48 h), failed or rejected orders, late shipments and out-of-stock-after-sale (30 days). Below the threshold (default 60, with at least 5 orders) the supplier is suspended: no imports, no new order routing (another in-stock supplier is used), its listings come off sale. Suspension is logged and alerted, never lifted automatically; "Lift suspension" keeps the supplier active until you clear the override.
- **Alerts** have a severity (info, warning, needs attention). Needs-attention alerts are emailed and warnings go in the daily digest, both by the notifications email job (`src/lib/automation/owner-notify.ts`). An order that fails at any stage (supplier failure, on hold, refund failure, held by a limit) raises a needs-attention alert.
- **Start-up recovery.** A worker frees stale leases and makes an interrupted import due at once when it starts; the Automation page shows "recovered N jobs / resumed import X at page P".

Admin area: `/admin` has its own layout (no store header or footer). A top bar shows store mode (SANDBOX/TEST/LIVE), the kill-switch state and the open-alert count; on a phone the sidebar becomes a Menu button. `/admin/automation` shows today's orders and revenue, paid-but-unsent orders, running jobs, the last 20 business events, database response time, worker heartbeat age (OpsHeartbeat), last cron trigger and alerts by severity (refreshed every 15 seconds), then orders awaiting approval, alerts, jobs, suppliers, import progress with ETA (products per minute; time left only when the supplier reports its catalogue size, otherwise "unknown"), costs for today, 7 and 30 days (actual against estimated), hidden products, limits and recent runs. Times are in America/Chicago (`OWNER_TIMEZONE`).

Process crash test: `node e2e/worker-crash.mjs` starts `npm run worker`, kills it with SIGKILL mid-job, starts another worker and checks the dead run is marked ABANDONED within the lease time and the job is taken over. It uses `AUTOMATION_LEASE_MS` (shorter leases) and `WORKER_JOBS` (run only some jobs in this process), which are also usable in production.

### Run it always-on

Pick one (or more: extra copies are safe).

```bash
npm run worker                      # foreground; Ctrl-C or SIGTERM finishes running jobs, then exits
```

- **systemd:** `deploy/smash-worker.service` (instructions in the file). Restarts on crash.
- **Docker:** `Dockerfile` (`CMD ["npm","run","worker"]`): `docker build -t smash-worker . && docker run -d --restart=always --env-file worker.env smash-worker`
- Needs `DATABASE_URL` and `SECRETS_KEY` in its environment. Migrations are applied separately with `npx prisma migrate deploy`.

### Run it on a serverless host (Netlify, Vercel, GitHub Actions)

`POST` or `GET /api/cron` with `Authorization: Bearer $CRON_SECRET`. `CRON_SECRET` must be **at least 32 characters**; a shorter secret is refused even if it matches.

| `mode` | Effect |
| --- | --- |
| `due` (default) | Runs every job that is due, within a ~4 minute budget. Call every 1-5 minutes. |
| `<job>` | Runs that job now unless it is paused, dead-lettered or already running |
| `all` | Runs each job once, same skips |

Duplicate or overlapping triggers are harmless (the lease skips them). Examples: `deploy/cron/github-actions.yml`, `deploy/cron/netlify-scheduled-function.ts.example`, `deploy/cron/vercel.json` (Vercel Cron sends `GET` with the bearer token automatically when `CRON_SECRET` is set). Generate a secret with `openssl rand -hex 32`. Serverless functions have time limits, so large first-time catalogue imports are slow there; an always-on worker is better for that.

## Email and notifications

**Nothing is sent by default.** The provider is the *dev outbox*: every message is rendered and stored in the
`EmailMessage` table, and you read it at Admin > Email > Outbox. No email leaves the server until you pick Resend
or Postmark, save a key, and tick "Authorise LIVE sending" in Admin > Email.

- **Outbox.** Business events write one outbox row, never send inline: order confirmation (inside the
  payment transaction), late payment, shipped (one per supplier shipment), delivered, refund issued, cancellation
  (hooked in `transitionOrder`), subscription started/paused/resumed/cancelled, welcome, email verification,
  password reset and password changed. Rows are unique per template + event + recipient, so replays queue nothing new.
- **Delivery job** (`email`, every minute; also `POST /api/cron?mode=email`). Leased claims (`FOR UPDATE SKIP LOCKED`),
  render from fresh data, retry with backoff (1 min doubling, 6 attempts) then DEAD (requeue from the admin page).
  Runs during an emergency shutdown, because receipts and password resets are not supplier spending.
- **Suppression.** Hard bounces, complaints and manual blocks stop all mail to an address; an unsubscribe stops
  only non-transactional mail (welcome). Signed unsubscribe links, `List-Unsubscribe` + one-click POST.
  Bounce webhooks: `/api/email/webhooks/resend` (Svix signature) and `/api/email/webhooks/postmark` (basic auth).
- **Templates** (`src/lib/email/templates.ts`): branded from `src/config/brand.ts`, table layout, dark-mode
  styles, plain-text twin, no images, pixels or tracked links (Postmark tracking is switched off per message;
  Resend tracking is a domain setting you must leave off).
- **Password reset and verification.** 256-bit single-use tokens, stored as SHA-256, reset expires in 1 hour,
  verification in 48 hours; same answer for unknown addresses; 3 requests per hour per address, 10 per IP,
  20 wrong tokens per IP per 15 minutes. A reset signs out every session. Secret links are scrubbed from the
  outbox after sending through a real provider, and after 24 hours in the dev outbox.
- **Owner alerts.** Set the owner alert address in Admin > Email. Alerts of severity *needs attention* (dead job,
  failed order, spending limit holding orders, products hidden as unprofitable, recall, worker down for 15+
  minutes, undeliverable customer email, supplier submission out of retries) get one email per alert key per 6
  hours at most. Warnings go into one daily digest (after 14:00 UTC). The automation hook is
  `queueOwnerAlert(alert)` in `src/lib/automation/owner-notify.ts`. Worker-down detection only works if something
  other than the worker also triggers the email job (the cron endpoint), because a dead worker cannot report itself.
- **Setup wizard.** `EMAIL_PROVIDER`, `EMAIL_API_KEY` and `EMAIL_FROM` (from the wizard or the host) fill in
  whatever Admin > Email leaves unset. They never switch on live sending alone.

**Resend and Postmark adapters are written from their official API docs and are not tested against the live
services** (only against fakes). Before going live: verify your sending domain with the provider (SPF and
DKIM records, plus a DMARC record), send yourself a test, and configure the bounce webhook.

## Browser tests

With the server running on port 3100 and the dev seed loaded (`npx tsx scripts/seed.ts 120`):

    npm install --no-save playwright-core
    BASE=http://localhost:3100 ADMIN_PASSWORD=<password> node e2e/journey.mjs

The script covers browsing, search, product page, cart, checkout refusal without Stripe keys, wishlist, order tracking, the admin login gate and the connection center. It uses the system Chrome at `/usr/bin/google-chrome`; change `executablePath` on other machines.

## Test counts

`npx vitest run` runs every unit and integration test (92 at the last run). Set `TEST_DATABASE_URL` to a disposable database; the suite truncates tables.
