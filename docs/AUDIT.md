# SMASH Market: audit, 13 Dec 2026

Evidence-based snapshot taken before further work. Nothing was deleted or rebuilt. Secrets are not shown anywhere here.

## 1. Repository

| Item | State (evidence) |
| --- | --- |
| Repo | github.com/swagbb8/smash, public. `main` = `a993574` at audit start, the same as the workspace's `integration` branch |
| Work branch | `launch-hardening` (this audit and the fixes listed in section 7) |
| CI | GitHub Actions "Tests" passed on the latest `main` commit (runs that were superseded by a newer push show as cancelled) |
| Tests | 878 automated tests in 72 files, all passing (full local run, 12 Dec 22:57 Chicago), plus 15 browser scripts in `e2e/` |
| Size | About 39,000 lines of TypeScript; 34 database migrations; Next.js 16.5, React 19, Prisma 6.19 |
| Database | Neon Postgres (free plan): 93 MB used of the 1 GB cap |

## 2. Environments: preview (rehearsal) vs production

| | Preview (exists) | Production (does not exist yet) |
| --- | --- | --- |
| URL | preview--smash-preview-m109.netlify.app (password-protected; private) | none. A public URL needs a production deploy |
| Host | Netlify branch deploy, team of mockingstreak109@gmail.com, Free plan | blocked: the Free plan's credits for production deploys are used up until 27 Dec (or the $9/mo Personal plan) |
| Database | Neon (the same database production would use) | same |
| Payments | Stripe **test** key saved encrypted in the database; live checkout OFF; live refunds need ALLOW_LIVE_STRIPE=true | needs Stripe account activation by the owner, the live key, and an explicit live switch |
| Supplier orders | OFF (`supplierOrdersEnabled=false`); caps set to $100 a day and $60 an order | turned on only at launch, with the owner's OK |
| Automation | short jobs run (fulfil, retry, tracking, reprice, email, watchdog: last success 13 Dec). Long jobs (discover, sync, recalls) died mid-run and were dead-lettered on 8 Dec; see section 6 | same code; long jobs move to GitHub Actions |
| Nightly import | GitHub Actions workflow ready, but waiting for the owner to add 2 repository secrets (this workspace cannot set them) | same |

## 3. Integrations

| Integration | Built | Connected | Verified how |
| --- | --- | --- | --- |
| **Stripe** (Checkout, webhooks, refunds, ledger sync, Issuing controls) | yes | test key saved; 8 webhook events received (6 processed, 2 ignored) | 12 Dec: real test-mode purchase (Checkout page, test card) → paid order; `scripts/stripe-test-verify.ts`: payment, refund, session expiry, ledger matches Stripe |
| **CJdropshipping** (catalogue, stock, freight, orders, payment, cart/Auto Payment, delete) | yes | connected, key encrypted in database | about 5,030 live CJ products imported; 12 Dec test order created at CJ unpaid (cost $5.60) and deleted (CJ status TRASH) |
| **Neon** (Postgres) | yes | yes | all migrations applied; scripts reach it over websocket |
| **Netlify** (hosting, scheduled cron) | yes | preview only | preview returns 200; production blocked by credits |
| **GitHub Actions** (tests, nightly import, diagnose, Stripe verify) | yes | tests run on every push | import skips quietly until secrets exist |
| **Printify** (catalogue, orders, product creation for SMASH Originals) | yes | not connected (no account yet) | recorded-response tests only |
| Printful, Prodigi, AliExpress, BigBuy, Supliful, CSV/XML feed | adapters built | not connected | recorded-response tests only (Supliful kept off: supplements are held) |
| Mercury (read-only bank balance) | yes | not connected | unit tests |
| Email (receipts, password resets) | yes | not configured | customers get Stripe's receipt only |
| Sandbox "mock" supplier | yes | for tests only | its 263 products are hidden whenever STORE_MODE=production |

## 4. Catalogue

- 6,919 products in the database. 5,252 were marked published at audit time; the number a shopper can actually buy (published, compliance-cleared, with a live real-supplier listing) is lower: 4,687 on 14 Dec, the same figure the home page shows ("4,686 products across 10 departments"). Counts quoted as "live" in hourly notes include held and sandbox products, so the sellable count is the one to trust. By department (14 Dec): clothing 1,848, home 748, pet supplies 646, electronics 589, beauty 373, automotive 183, outdoors 134, fitness 98, tools 57, jewelry 10, toys 1.
- Compliance: 838 products blocked by never-sell rules and 140 held for review. Foods, drinks and supplements are held; adult products are blocked; over-the-counter drugs are held.
- Import: paginated and resumable (cursors in the database), deduplicated (one product, several supplier listings), with profit and delivery-time floors and a daily cap on new products.
- Price safety: in the last sync, 64 price changes larger than 15% were held instead of applied.

## 5. Payment and fulfilment safety (built and tested)

| Requirement | Where |
| --- | --- |
| Webhook signature verification | `src/lib/payments/stripe.ts` (`verifyWebhook`), `src/app/api/stripe/webhook/route.ts` |
| Idempotent events (each Stripe event processed once) | `src/lib/payments/stripe-events.ts` (WebhookEvent unique by event id) |
| The customer pays first; suppliers are paid separately | default funding mode SELF_FUNDING (`src/lib/finance/business-funds.ts`): a supplier is paid only from verified business money |
| Explicit spend limits | per-order and daily caps (`ControlSettings`), one shared daily limit across suppliers (`src/lib/automation/spend-policy.ts`) |
| Funds buffer | checkout-time reservations of supplier cost (`reserveCheckoutFunding`), wallet reserve forecast (`src/lib/finance/wallet-forecast.ts`) |
| Unknown payment outcome | PAYMENT_UNKNOWN stays reserved until checked with the supplier; never retried blindly |
| Tax, refunds, chargebacks in the books | double-entry ledger (`src/lib/finance/ledger.ts`): sales_tax_payable, refunds, disputes; Stripe balance transactions synced (`stripe-sync.ts`) |
| Tracking | `tracking` job pulls supplier tracking; customer page `/track` |
| Failure reconciliation | `retry` job, supplier-order reconciliation, owner alerts, dead-letter queue |

**Gap found:** chargebacks were booked in the ledger and counted against spendable money, but a new dispute did not alert the owner or stop an order that had not yet gone to the supplier. Fixed on this branch (section 7).

**About "instant split" payments:** Stripe cannot pay CJ at the moment a customer pays. Stripe Connect splits money only between Stripe accounts (for example a marketplace and its sellers), and CJ does not take payment that way. CJ is paid from its wallet, or from a card or PayPal saved at CJ. New Stripe accounts also hold the first payout for about 7 days, then pay out on a rolling schedule. So supplier payments are always a separate step from your business money, made within the caps above, and never your personal account unless you choose that.

## 6. Operational problems found

1. **Long jobs died on Netlify.** On 8 Dec, discover, sync and recalls each failed 6 times ("lease expired: process died mid-job") and were dead-lettered. Re-run in this audit, they died again: sync and recalls each started and held their lease, and the requests ended with a proxy inactivity timeout and a Netlify "unknown error". Cause: a serverless request cannot run for minutes. While dead-lettered, **stock and price sync was not running**, so prices and stock could go stale.
2. 37 open owner alerts: 26 products hidden automatically (gone out of stock or unprofitable), 3 dead jobs, 3 failing-job warnings, 3 recovered leases, and 2 price-limit notices. None of them involve money.
3. No email provider, so customers rely on Stripe's receipt and the `/track` page.

## 7. Changes made on `launch-hardening` (in order)

1. This audit.
2. Long jobs moved off the short serverless cron: `/api/cron` now skips discover, sync and recalls on Netlify/Lambda (`CRON_LONG_JOBS=on` overrides). The nightly GitHub job runs sync and recalls as managed jobs (same leases, retries and alerts), keeping the last quarter of its time for them. The dead letters were cleared. `scripts/lib/neon-ws-preload.cjs` lets the same job run from this workspace.
   **Result (13 Dec, managed sync run against the live database):** sync SUCCEEDED. It checked 200 CJ products: 113 had been removed or sold out at CJ and were unpublished, and 58 were repriced. Live products went from 5,256 to 5,149. So the stale-stock risk was real, and is now handled whenever sync runs.
   **Update 13 Dec (daily run):** the recall job completed for the first time (521 seconds, far too long for a serverless request): 1,211 notices fetched from openFDA and CPSC, 655 new, 0 products matched or quarantined. A second sync pass took the live catalogue from 5,149 to 5,038 (more CJ products gone or sold out).
   **Was open:** the recall job had never completed (`lastSuccessAt` empty). Both recall feeds respond from here (openFDA 200, CPSC 200), but it could not be re-run in this session because a lease from an interrupted run was still held. It runs nightly in GitHub Actions once the 2 secrets exist; check it in `/admin/alerts` or JobState.
3. Chargebacks: `charge.dispute.created` and `charge.dispute.closed` are now handled (owner alert, order note, unsent supplier orders held).

## 8. Built vs planned

**Built:** storefront (search, departments, product pages, cart, Smart Cart, Build Mode, kits, wishlist, reviews, tracking, returns and cancellations); admin (setup wizard, connections, supplier network, command center, orders, refunds, compliance, alerts, branding); Stripe checkout, webhooks, refunds and ledger; CJ end to end; self-funding supplier payments with caps; catalogue import and sync; recall checks; SMASH Originals pipeline (not connected).

**Planned (in docs/UPGRADES.md):** production hosting; Stripe live activation; business bank account for paying CJ automatically; nightly import secrets; email provider; supplier terms/fees verification table per supplier; more suppliers (Printify account, Gooten, Kole, EPROLO, HyperSKU, AliExpress app); SMASH Originals live; mobile app (last).
