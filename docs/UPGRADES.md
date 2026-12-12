# Daily upgrades (before launch)

One item per daily run, top to bottom. Each run also tops up the catalogue (a targeted CJ import for thin departments
and unfilled kit slots, within CJ's daily allowance), then tests, deploys the private preview and tells Ash what changed.

Ground rules for every run: preview only (never remove the password or go public), no live payments, no spending, no
new paid services, SMASH Drink Lab stays deferred, foods/drinks/supplements stay held until labels are reviewed.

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

## Done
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
