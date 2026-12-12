# SMASH project state (single page; update when something material changes)

Last updated: 2026-12-12 (afternoon). Master prompt: docs/master-prompt/MASTER_PROMPT.txt.

## Live facts
- Code: github.com/swagbb8/smash (public; no secrets in it), branch `integration` pushed to `main`.
- Preview: https://preview--smash-preview-m109.netlify.app (free branch deploy, password gate). Production Netlify
  deploys are out of free credits until 2026-12-27; launch host plan: Google Cloud Run free tier (Ash signs up).
- Database: Neon Free (1 GB cap; imports stop at 850 MB). 86 MB, 6,368 products, 4,747 live (Dec 12).
- Payments: Stripe live account set up but not activated (Ash: identity, bank, 2-step). Live charges off.
- Supplier orders: off until Stripe is live; then CJ with a $100/day cap and CJ balance funded by Ash.

## Supplier registry
- Connected: CJ Dropshipping (API; free account: 1 req/s, 50,000 points/day = about 1,500-2,500 new products/day).
- Defined, waiting on Ash's sign-up (laptop + Chrome): AliExpress DS, Eprolo, Banggood, HyperSKU, DSers, Kole,
  Essential Pet, TeleDynamics, print-on-demand network. Details: docs/suppliers/research-notes.md,
  src/lib/supplier/definitions.ts.

## Money rules (from the master prompt, already enforced or planned)
- Never spend unsettled customer money: supplier orders are paid from the CJ balance Ash funds, never from pending charges.
- Supplier payments: reserved under a lock before paying (daily and per-order caps hold under concurrency); an uncertain payment is PAYMENT_UNKNOWN and is never paid again automatically; checkout needs a fresh wallet balance that covers the cart plus everything already committed plus the reserve.
- Order lines stay with the supplier order they were sent to; re-routing only after that supplier cancels.
- Supplier funding modes: Self-funding (default; card-billed suppliers paid only from business money already received), Funded automatic (plus an approved float), Manual (owner approves everything). CJ wallet is still topped up by hand (no API for it), from business money.
- Checkout reserves supplier wallet money before Stripe; released only when Stripe confirms the session cannot be paid.
- Books: double-entry ledger synced from Stripe balance transactions. Owner payouts: off until authorized with the admin password; never changes bank details; booked only when Stripe says paid.
- Revenue is not profit: OrderProfit records cost, fees and margin per order; the admin Finance page shows net.
- Payouts go to the bank on the Stripe account only; changing it needs Ash.
- Approval needed for: live payments, spending, payout destination, security changes, production deploys.

## Automation (real jobs, not prompts)
- GitHub Actions `import.yml`, nightly 1:17 am Chicago: walks all 574 CJ categories. BLOCKED until Ash adds repo
  secrets DATABASE_URL (Neon, unpooled) and CJ_API_KEY.
- Netlify `cron-tick` (stock/price sync, fulfilment, kits): runs only on a production deploy, so paused until launch.
- Daily Claude upgrade run (send_later chain, 8:17 am): small improvements; kept lean on credits.
- Owner command center: /admin/command (master pause, test all, needs-you list). Add it to the iPhone home screen from Safari's Share menu.
- Supplier auto-pay from the CJ wallet: built, off until the owner turns it on in the command center.

## Roadmap
- Now to launch: GitHub secrets; supplier sign-ups; Stripe activation; Cloud Run host; real test order; go live.
- Year 1: 3+ suppliers syncing nightly; 25k-50k products within the free database; daily price/stock sync;
  reviews after delivery; returns and claims flow; monthly profit report.
- Years 2-3: paid database tier when revenue covers it; more suppliers in parallel; own branded kits; email
  marketing with consent; tax filing support.
- Years 4-10: international shipping where suppliers support it; SMASH-brand products (Drink Lab stays deferred
  until food/drink compliance is done); keep every change behind tests, review and rollback.
