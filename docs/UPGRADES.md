# Daily upgrades (before launch)

One item per daily run, top to bottom. Each run also tops up the catalogue (a targeted CJ import for thin departments
and unfilled kit slots, within CJ's daily allowance), then tests, deploys the private preview and tells Ash what changed.

Ground rules for every run: preview only (never remove the password or go public), no live payments, no spending, no
new paid services, SMASH Drink Lab stays deferred, foods/drinks/supplements stay held until labels are reviewed.

## LAUNCH MODE (Ash, Dec 12 9pm): no new features until SMASH is public and taking orders
Daily runs: work on the `launch-hardening` branch (draft PR #1), not main; no new features. Each run: stock/price sync
(the catalogue loses about half of what it checks to CJ removals), then the next launch item: per-supplier terms, returns
and fees table (P2), reliability and mobile fixes (P4). Stripe: the saved key is a TEST key for the "SMASH sandbox"; no live key saved yet (checked hourly).
Verified Dec 12 (local copy of the store, Stripe TEST mode): cart > Stripe Checkout (test card) > signed payment event >
order PAID > real CJ order created unpaid (SD2612130455480659200, $5.60) > deleted at CJ; stripe-test-verify passed (payment,
refund, session expiry, ledger matches Stripe). Saved on Neon: identity (support Ashtonauto07@gmail.com, no address shown),
shipping rule supplier_quote, caps $100/day $60/order. Waiting on Ash (checklist sent): Stripe activation + live key in
/admin/setup; hosting (Netlify Personal $9/mo on mockingstreak109@gmail.com, or free on Dec 27); a business account for paying CJ
(Novo or Bluevine; Mercury needs an EIN) since he will not prefund; Illinois sales tax registration; policies reviewed. When hosting exists: set
NEXT_PUBLIC_SITE_URL to the public URL BEFORE building (it is baked in at build), remove PREVIEW_PASSWORD for production,
ALLOW_LIVE_STRIPE=true only after his live key + tick, then a real small purchase with his OK.

## Standing directive from Ash (Dec 12, read first every run)
Treat SMASH as your own business. Understand the whole vision (docs/STATE.md), research the best solutions, connect as many
legitimate suppliers as possible, automate everything commercially feasible, and keep improving the site. Never stop at the
first solution; look for better alternatives. Keep every unfinished objective (the Next list below) and resume it each run.
Make your own technical decisions. Involve Ash only when something truly needs him (his accounts, identity, money, or an
approval the rules require), and then give the exact link, the button, the reason and the cost. Success = working results,
not plans. Safety rules below still apply (no live payments, spending or publishing without his approval).

Each run, in this order: (1) grow the catalogue (CJ allowance resets 6pm Chicago; target thin Build Mode slots and
departments: see "Build Mode gaps" below), (2) take the top Next item and ship it with tests, (3) verify on the preview.

### Nightly import (Dec 12)
GitHub's "Catalogue import" (import.yml) needs the repo secrets DATABASE_URL + CJ_API_KEY. This workspace's proxy blocks the
GitHub secrets API (403, policy: do not retry), and typing keys into web forms is not allowed, so Ash adds them himself
(asked Dec 12). Until a run shows success (`gh run list -R swagbb8/smash --workflow import.yml -L 1`), each daily run does
the import here with the same script, which walks CJ's real category tree (569 categories, least recently visited first):
`set -a; . ./.env.neon; . ./.env.preview-secrets; set +a; DATABASE_URL="$DATABASE_URL_UNPOOLED" NEON_WS=1 NODE_OPTIONS=--require=./scripts/lib/neon-ws-preload.cjs IMPORT_BUDGET_MIN=8 STORE_MODE=production timeout 590 npx tsx scripts/actions-import.ts`
(it now also runs stock/price sync and recalls at the end; see docs/AUDIT.md)
(about 160 new products per 8 minutes; run it 2 or 3 times per day while points last). Note: import-supplier-ws.ts KEYWORDS
are split by "|", not commas. For a specific gap use "category:<CJ id>" keywords (ids from GET /product/getCategory).

### Build Mode gaps
All 8 projects fill every required slot at their default budget (checked Dec 12 on live data). Recheck after big imports.

## CJ API points (read before importing)
- Every CJ account gets 50,000 points a day (reset 00:00 UTC = 6 pm Chicago), refilled at about 35 a minute. listV2 costs 50 a page; product, stock and freight lookups cost 10 each. So about 1,500 to 2,500 new products a day on the free account. Orders add points ($1 = 100 points).
- CJ suspends API access after 30 days with no orders; reactivate on the CJ API page (no ticket).
- The store's own cap: 5,000 new products per Chicago day (Admin, Automation). It resets at midnight.
- Imports skip products checked in the last 3 days and stop at 850 MB of database (Neon Free caps at 1 GB and suspends the database when it is full).

## Hosting credits (read before deploying)
- Netlify Free = 300 credits a month; every production deploy costs 15 (so 20 a month). Preview and branch deploys cost 0.
- Deploy the private preview as a free branch deploy: `npx netlify deploy --build --alias preview` (with the .env files moved aside). Ash's link stays https://preview--smash-preview-m109.netlify.app, behind the same password. Do not use --prod.
- Never publish a preview to production to get around the limit. The real launch goes on a host that allows a live store for free (plan: Google Cloud Run free tier), set up with Ash.
- On the Free plan Netlify pauses every site on the team once credits run out, so keep preview traffic light.

## SMASH Originals and the app (Ash's Dec 12 brief; permanent tasks, keep marketplace growth going alongside)
Built: brand library + /admin/branding (original wordmark/mark, upload with background removal, whole-style approval),
public artwork at /brand/asset/<sha>.<png|svg>, Printify pipeline src/lib/originals/pipeline.ts (tee, hoodie, mug, sticker,
tote; light/dark logo by product colour; US provider first; resumable stages; daily allowance). Waiting on: Ash's Printify
account + API token (pasted in Admin, Connections; Printify needs a store of type "API"/custom integration) and his style
approval. Then: run "Make branded products now", check real mockups and costs, add the SMASH Originals header chip.
- [ ] Printful: File Library upload by URL (/brand/asset works now), sync products, inside labels/packing inserts (check cost)
- [ ] CJ private label: product/individualization/add and packaging/connection/create from the CJ docs (no-MOQ only)
- [ ] Prodigi: posters/wall art from the same artwork (sandbox first)
- [ ] Design engine: original collection designs (gym, auto, gaming, fishing, camping, pets, minimalist), demand-led, daily cap, no AI cost by default
- [ ] SMASH Custom: customer text/image personalization editor, private customer uploads (separate from company art), saved with the order
- [ ] Unpublish Originals that become unavailable/unprofitable (sync already does this for Printify listings; verify)
- [ ] Mobile app: apps/mobile (Expo Router, TypeScript) on versioned /api/v1 endpoints (catalog, search, product, cart, checkout via Stripe Checkout in a browser, orders, tracking, saved projects), OpenAPI spec, push notifications; owner dashboard; no secrets in the app; EAS builds only with Ash (developer memberships cost money)
- [ ] Gooten, Gelato, Apliiq, CustomCat, Spreadconnect, Teelaunch: check API access, MOQ, billing; build the best two

## Done
- 2026-12-12 SMASH Originals foundation: brand library and branding studio, safe logo uploads, public artwork URLs (site stays private), Printify product-creation methods and a resumable pipeline (10 tests with a fake Printify: approval gate, US provider choice, one upload per logo, no duplicates after a failed create, daily allowance); Neon migrated and seeded
- 2026-12-12 Smart Cart on the cart page: cheaper look-alikes and cheaper items of the same type (Build Mode type names), faster look-alikes (3+ days sooner, at most 10% more), duplicates, and the missing pieces of a project the cart is building; one-tap swap when neither item has options, "swap all" only for near-identical items, re-checked on the server; ships-from-N-suppliers note; 8 tests (pure rules plus a real cart in the test database); live check on a temporary cart found a yoga mat $130 cheaper and a missing band for a home gym
- 2026-12-12 Nightly import walks CJ's category tree (one getCategory request) instead of text searches; never-sold categories (adult, food, supplements, weapons) skipped; NEON_WS=1 lets the same script run from the workspace; import.yml ends quietly with a note until the secrets exist (it had failed and emailed every night); verified live: 161 new products in 8 minutes; plus targeted category imports for fishing, camping, car care, yoga (about 250 more), and every Build Mode project now fills completely
- 2026-12-12 Build Mode (/build): 8 projects (gaming setup, fishing kit, puppy starter, car detailing, home gym, bedroom makeover, home office, camping for two) filled from the live catalogue by fixed rules (budget shares by weight, required first, optional while money remains, upgrades with leftovers, swaps kept, no product used twice, missing items reported, never invented); shipping from the checkout calculation; add all or one at a time; budget and swaps live in the link, so projects save and share by URL; "Build" chip in the header. Live fill on Neon: home office 8/8, gaming 6/8, puppy 7/8, bedroom 6/7, home gym 5/8, detailing 5/7, camping 2/7, fishing 1/7
- 2026-12-12 Catalogue: +201 CJ products from a manual sweep (6pm allowance reset)
- 2026-12-12 Autonomous funding: CJ Auto Payment path (CJ docs: Auto Payment pays cart orders daily at a scheduled time from the wallet or a bound Stripe card; createOrderV2 payType 3 skips the cart, so SMASH adds each funded order with POST /shopping/order/addCart and never pays it itself; SUPPLIER_AUTOPAY status counts against the shared daily limit; paid status read from CJ and booked; intercepted and late payments alerted; switching paths never pays twice); funding priority (Stripe card balance, verified business bank, approved float as a rolling 7-day allowance, then wait, then owner after N days; only balances read in the last 30 minutes count, charges since the read subtracted; books alone never approve spending); read-only Mercury bank balance (token encrypted, no account numbers kept); Stripe Issuing module (verified card balance, supplier cards with per-charge and daily limits and last-4 only, real-time authorization approve/decline that must match an order SMASH sent that supplier, emergency pause declines); customers see Stripe's real availability date instead of a fixed number of days
- 2026-12-12 Self-funding: three modes in the command center (Self-funding default, Funded automatic with an owner-approved float, Manual), switched with the admin password; card-billed suppliers are paid only from business money in the books (Stripe payouts to the business bank, plus an opening balance the owner can record once, plus the approved float), checked under the shared spending lock, so orders wait for settled sales instead of using personal money (tested: wait then send, two at once with money for one, float limits, unapproved float ignored); each card charge is booked when the supplier accepts the order (business debit, business credit card or a Stripe Issuing card, the owner's choice); manual mode holds every order and stops automatic payments; the router prefers suppliers that bill automatically (+3% for a wallet you top up, +8% for manual payment) unless the other is genuinely cheaper; the cart warns customers about a delay only while orders are actually waiting; earnings section now shows sales, supplier costs, shipping, fees, tax owed, refunds and disputes from the books
- 2026-12-12 Supplier expansion cycle: Prodigi adapter (new, from the public v4 docs; sandbox by default; designs-on-SKUs templates; prices from Prodigi quotes in USD only; ordering off until switched on; idempotent orders; tracking and cancel; 4 recorded-response tests); Supplier Network page (/admin/network) with honest maturity from evidence (code, saved keys, passed test, live products, accepted orders, payments), filters (department, free/paid, automatic billing, public docs, US warehouse, status), sign-up and docs links, a ready-to-send access request for suppliers whose API or feed is private (Eprolo, HyperSKU, Banggood, TeleDynamics, Kole, Essential Pet, Matterhorn), and password-protected "approve for real orders" only after ordering and payment are verified; one daily supplier-spending limit across every supplier and payment method (card-billed orders count when submitted, CJ when paid, same lock; tested with a CJ payment and a card-billed order at the same moment); built suppliers get their payment method when first connected (CJ prepaid; Printful, Printify, Prodigi card-billed); scripts/stripe-test-verify.ts for a real Stripe test-mode run (payment, refund, checkout session expiry and reservation release, ledger sync and reconciliation, webhook signature), blocked locally because the saved test key is a placeholder
- 2026-12-12 Directive cycle 4, steps 1-7: earnings count as verified only when the books check out (fresh complete sync, fresh reconciliation with zero difference, empty review queue, no missing paid orders, no unmatched money, no unknown supplier payment, no unconfirmed refund, fresh wallets, refreshed first if stale; 12 failure cases tested); payouts split into a read-only reconciliation (finds a lost payout by its metadata, never creates or retries) and a single creation path that re-checks authorization, pause, mode, Stripe account, bank, manual schedule, any unfinished payout of any period, minimum interval, maximum and freshly computed earnings, with a locked reservation (tested: 3 parallel runs make 1 payout; changing frequency cannot make a second while one is unfinished); paid-at-once and repaired payouts are booked in the same transaction as their status, returned payouts get a reversal entry; payouts to the business bank are transfers, only a personal bank (owner's choice) or "I moved it" counts as paid to the owner, with distribution vs withdrawal; unmatched Stripe payments held (not revenue) and corrected when the order appears; refunds return their sales-tax share; pending/available follows Stripe status; other currencies, unknown categories and unmatched refunds go to a review queue; zero movements skipped; checkout attempt id in Stripe metadata so a lost session is found again, holds released only when Stripe has no session, paid checkouts convert only once their order is paid, paid-with-no-order alerts the owner; Supplier funding section with usable funds, 7/14/30-day spend, no forecast until a week and 5 orders of history, current/2x/5x/shock scenarios, wallet target, one alert when under 5 days
- 2026-12-12 Money system (directive cycle 2, steps 1-6): an uncertain supplier payment stays reserved after the owner is alerted (flag, not a state change; tested); cancelled orders void their supplier payment; checkout reserves supplier wallet funds under a lock before the Stripe session exists (tested: 8 parallel checkouts, wallet for one, exactly one reserved; without the lock 4-5 got through), released only when Stripe says the session cannot be paid (expired, delayed payment failed, or never delivered), held through delayed payments, sessions now expire in 30-60 min; double-entry ledger (17 accounts, balanced entries, integer cents, unique per event, TEST and LIVE apart); Stripe balance transactions synced in resumable pages with checkpoints, availability dates, refunds, disputes, payouts to bank (never revenue), unknown types to "needs review", reconciliation against Stripe's balance; supplier payments and wallet top-ups booked; owner earnings with every hold listed once and "not verified" when a figure is missing; payout settings with password and AUTHORIZE, one payout per period by Stripe idempotency key, only on a manual Stripe schedule, booked as paid to the owner only when Stripe says paid; "I moved it" for automatic schedules
- 2026-12-12 Payment safety (Priority 0): supplier spend is reserved under a database lock before paying, so parallel workers cannot pass the daily limit (tested with 3 workers; without the lock they spent $110 of a $100 limit); timeouts and interrupted payments become PAYMENT_UNKNOWN and are only reconciled read-only, never paid again, owner alerted after an hour (tested: supplier charged, response lost, one payment); checkout checks the prepaid wallet for that cart (missing or stale balance never counts, stale is refreshed first; unpaid orders, in-flight payments, paid-but-unsent and pending checkouts all counted); order lines are pinned to the supplier order they went to and re-routed only after a CANCELLED (tested: without it a retry re-sent a shipped line to a second supplier); supplier funding type recorded (CJ = prepaid wallet, manual top-up; CJ has no top-up API)
- 2026-12-12 Printify: customer's region and zip used for freight, shipping method kept and never downgraded; checkout links use SITE_URL or the request's own address instead of localhost; Cloud Run script runs migrations on the direct connection after confirming the database host, uses a dedicated least-privilege runtime account, sets SITE_URL, and stages the Stripe webhook secret after the endpoint exists
- 2026-12-12: Owner command center (/admin/command, add to iPhone home screen from there): needs-you list with direct links, live products, suppliers, orders, supplier payments due, CJ wallet, Stripe settled vs pending, safe to take out, database use, jobs, master pause, test-all-connections, run-import link.
- 2026-12-12: Automatic CJ supplier payment (off by default): per-order and daily caps, checks CJ before paying so nothing is paid twice, wallet reserve, waits for funds and pauses checkout when the wallet is short, low-wallet alerts. CJ tracking now reads getOrderDetail.
- 2026-12-12: GitHub: connection check (Actions > Connection check, OK/PROBLEM only) runs before every nightly import; tests and dependency audit on every push. Cloud Run: deploy/cloudrun/setup.sh for Google Cloud Shell (Secret Manager, min 0 / max 2, Cloud Scheduler every 5 min, budget link).
- 2026-12-12: Lean run: 7-minute CJ category sweep (+153 live, 4,747 total), kits rebuilt (10 live). Backlog tidied (deck modes, search suggestions and gift guide were already done).
- 2026-12-10: Children's products (title or supplier category) are held under a CPSIA rule until the owner has a Children's Product Certificate (111 held). Title clean-up for wholesale filler; title-less products skipped and hidden.
- 2026-12-10: Home hero is a live Smash or Pass preview (plays when on screen) with an honest new-in-24h count; gift guide at /gifts (live shelves, honest shipping note, seasonal home banner).
- 2026-12-10: Share my smashes (Saved page button, phone share sheet, /picks/<code> page with Swipe your own).
- 2026-12-09 evening: catalogue sweep across CJ categories: about 660 to 4,250 live products, 10 kits live. Fixed: products with many options failing to save (transaction time limit).
- 2026-12-09: Inventory: CJ import now searches every warehouse and reads China stock (getInventoryByPid); all 574 CJ categories in a nightly rotation (one page deeper per night); skip recently checked products; stop at 850 MB. Theme decks (Under $25, Deals when real, departments). Live search suggestions.
- 2026-12-09: Smash or Pass swipe deck (/smash: drag right save, left pass, up cart, undo, learns from smashes), phone app shell (one-row header, bottom tab bar with the deck in the middle), new shop filters (one-tap chips, bottom sheet with sort/price/department and a live result count), photo morph from card to product page, press feel on cards.
- 2026-12-09: Product page: swipe gallery (8 photos), option chips, sticky phone buy bar, Added-to-cart toast, delivery estimate from the supplier's quoted time (+3 handling days), real free-shipping threshold and return window, Goes with this from kits, restyled reviews. Netlify badge turned off (it covered the buy bar).
- 2026-12-09: Save hearts on every product card (synced, count in the header), restyled Saved page; split dimensions in titles rejoined.
- 2026-12-09: Daily spin — one free spin a day, real single-use codes (5/10/15%, $20 min, 48h), profit guard caps the discount at the minimum-profit floor; /spin page, home banner, header chip, cart prefill.
- [x] 2026-12-07 Storefront redesign (cobalt/volt theme, wide display type, hero photo pile, department photo tiles)
- [x] 2026-12-09 Kits: auto-built sets of products that go together, /kits pages, add a whole kit in one tap, owner hide/show
- [x] 2026-12-09 Home feed with tabs (For you, Popular, New, Under $25, Deals), keeps loading as you scroll, department photo strip
- [x] 2026-12-09 Readable product descriptions (About this item + Details), "Rate it" prompts after delivery and on the product page
- [x] 2026-12-09 Free-shipping progress bar in the cart; supplier title cleanup (95 titles fixed); CJ category imports

## Next
- [ ] Stripe Issuing go-live (owner applies; Stripe approves): create the cardholder, cards per supplier, automatic transfers from the payments balance (Stripe's Balance Transfer API is a private beta), refund transactions into the books
- [ ] Gooten adapter (public docs), Kole feed mapping, Eprolo/HyperSKU once they send docs
- [ ] Operating payouts when Stripe's schedule is manual (today self-funding expects Stripe to pay out automatically to the business bank)
- [ ] Original SMASH designs (hosted on the production site) as Prodigi and Printify templates, once Cloud Run is live (Netlify preview is password-protected, so suppliers cannot fetch artwork from it)
Order from the Dec 12 engineering directive (Priority 0 is done):
- [ ] Ledger next: book customer refunds issued from the admin (refund_liabilities) before Stripe settles them; monthly money report from the books; sales-tax remittance entry
- [ ] Supplier funding comparison (manual top-up vs auto top-up vs card billing vs invoice) per supplier, from each supplier's own billing docs
- [ ] Optional bank automation for owner distributions: Mercury's API can move money between your own Mercury accounts and can create a send-money request that waits for your approval in Mercury (docs.mercury.com). Only if Ash opens a Mercury business account; Stripe itself cannot move money from a business bank to a personal one.
- [ ] P2 Stripe test-mode run on Cloud Run: checkout, signed webhook, duplicate webhook, order, simulated supplier order and payment, tracking, refund
- [ ] P3 One guided phone setup (database, CJ, imports, Stripe, test payment, supplier funding, hosting, test order, more suppliers, launch approval) that detects finished steps; supplier cards with Connect / Test / Enable / Import / Fund / Diagnose
- [ ] P4 Cloud Scheduler with OIDC to a private worker endpoint instead of the shared CRON secret
- [ ] P5 Import run records (source, workflow run, scanned, imported, updated, rejected, errors, status) instead of the cursor timestamp
- [ ] P6 Printify and Printful: shop/store discovery, read-only checks, original SMASH designs, approval settings verified (manual approval while testing)
- [ ] P7 AliExpress OAuth state binding and token-refresh locking; BigBuy currency rate with timestamp
- [ ] Supplier onboarding page per supplier (status, cost, connect button, test); Printify and Printful adapters from their docs (print-on-demand needs your own designs before it adds products); check BigBuy, Gelato API terms and costs before building; Supliful stays out (supplements are held)
- [ ] CJ cancel endpoint and returns flow against CJ docs
- [ ] Launch verification: full test-mode order on the Cloud Run host (Stripe test card -> CJ order created unpaid -> auto-pay off -> owner check), then one approved low-cost real order
- [ ] Monthly money report: settled sales, fees, refunds, supplier costs, profit, safe-to-take-out history
- [ ] (ongoing, daily) More CJ category sweeps (pages 2-5 of each kit category in /tmp/cjcat-kw.txt style lists) so every kit fills; rebuild kits
- [ ] Needs Ash's OK first (they change prices): kit bundle savings, buy-2-save offers. Real discounts only, each one kept above the minimum profit. (Daily spin approved and done.)
- [ ] Kit savings: a small bundle discount at checkout when a whole kit is in the cart, only where every item keeps the minimum profit
- [ ] Category pages: department photo banner and sub-category chips
- [ ] "Complete the kit" suggestions in the cart
- [ ] Faster images on phones (sizes, lazy loading, image optimisation) and a mobile performance pass
- [ ] SEO: sitemap, product structured data, share previews per product
- [ ] Accessibility and mobile polish pass
- [ ] Owner dashboard: "what changed today" summary

## Supplier growth (ongoing, every run)
- Targeted CJ imports for departments and kit slots with few products.
- Build adapters as soon as Ash's accounts give access: AliExpress (built, waiting on the developer app), Eprolo, Banggood, HyperSKU, Kole Imports, Essential Pet Products. Sign-ups need Ash at his laptop.
