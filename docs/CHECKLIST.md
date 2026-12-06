# SMASH development checklist

Resume here. Items are ordered by priority. Mark `[x]` only after the behaviour is tested end to end
(database, backend and UI), not when a single function exists.

## Phase 1: verify the existing system
- [x] Storefront sandbox leak closed: search, product page, wishlist, cart, add-to-cart, checkout
- [x] Feed importer hardened: HTTPS only, no credentials in URL, private-address block at connect time, redirect re-check, 50 MB cap, 60 s timeout
- [x] Restricted XML reader (DOCTYPE/ENTITY rejected)
- [x] Import reads every page; resumes after interruption (tested)
- [x] Background worker runs continuously and exits cleanly on SIGTERM (tested as a process)
- [x] Browser journey (15 checks): browse, search, product, cart, checkout refusal, wishlist, tracking, admin login gate, connection center, no client JS errors
- [x] Test counts reconciled: 92 tests (88 before the four worker tests were added); 105 after account and coupon tests
- [x] README and .env.example document SECRETS_KEY, STORE_MODE, worker, browser tests
- [ ] Browser test of a purchase, fulfilment, tracking and refund on a real order (needs Stripe test keys; can run with a simulated paid order)
- [x] Browser journey `e2e/journey.mjs`: 15/15 checks against `next start` on port 3100 with the dev seed

## Phase 2: complete the marketplace
- [x] Customer accounts: sign-up, sign-in, sign-out, scrypt password hashing, server-side sessions (hashed tokens, 30 days), order history, guest-to-account claim. Tested: 8 unit tests + browser test `e2e/account.mjs`
- [ ] Customer accounts: password reset and email verification (needs an email provider; blocked on credentials)
- [ ] Subscriptions: DB persistence, consent record, 30/60/90 day charges, cancel
- [x] Coupons: DB persistence, normalised codes, percent/fixed, expiry, minimum spend, first-order, category rules, atomic redemption limit (tested under concurrency), applied at checkout and recorded on the order
- [ ] Coupons: admin create/disable page
- [ ] Coupons: Stripe discount path verified in Stripe test mode (needs test keys; the code creates a one-time Stripe coupon)
- [ ] Verified reviews: existing server action checks purchaser; browser test and moderation page still to do
- [ ] Recommendations and trending score updates
- [ ] Departments: all requested departments populated from suppliers or sandbox (labelled)
- [ ] Advanced search: full-text index (tsvector + GIN), filters, facets
- [ ] Professional responsive design

## Phase 3: scale and profitability
- [ ] Million-listing performance test (labelled simulated)
- [ ] Duplicate detection across suppliers, supplier price comparison
- [ ] Automated pricing with minimum-profit floor
- [ ] Financial reporting: actual vs estimated profit after all expenses

## Phase 4: production readiness
- [ ] Setup wizard for supplier and payment connections
- [ ] Hosting and database deployment plan (cost estimate)
- [ ] Backups, monitoring, error recovery
- [ ] Full application test pass

## Blocked on external credentials or owner decisions
- CJdropshipping API key and open ID
- Stripe test keys and webhook secret
- Hosted PostgreSQL and hosting account
- Printful, Printify, Supliful, Wholesale2B, dropXL credentials and fees
- Sales tax configuration (rate table is intentionally empty)
- Shipping rate tiers from carrier or supplier quotes
- Legal review of supplement compliance and subscription terms
- SMASH Nutrition brand decisions
