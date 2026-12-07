# SMASH hosting cost plan (50,000 to 1,000,000 listings)

Researched 2026-12-06 with web search; page fetches where noted. Prices change often (Hetzner and Netlify both changed
in 2026), so every figure carries its source and a confidence note. **Nothing here was purchased or signed up for.**
Dollar amounts are USD per month unless stated. Where a price could not be confirmed it is marked **UNCONFIRMED**.

## 1. What the app actually needs

| Piece | Why | Constraint that drives the choice |
| --- | --- | --- |
| Web (Next.js 16) | Storefront + admin + API routes | Stateless; fine on serverless or a container. Netlify supports Next.js 16 ([changelog](https://www.netlify.com/changelog/next-js-16-deploy-on-netlify/)). |
| PostgreSQL | All data, full-text search (tsvector + GIN) | Needs RAM for hot indexes at 1M rows; serverless hosts need a pooled connection string. |
| Worker | `scripts/worker.ts`: fulfil every 2 min, retry every 2 min, sync 15 min, tracking 30 min, reprice 1 h, discover 6 h (20-minute runs) | **Always-on or frequently scheduled.** Discovery reads whole supplier catalogues. |
| Backups | Orders and customers are not recoverable otherwise | Off-machine copy plus a tested restore (`docs/deploy/BACKUPS.md`). |
| Email | Receipts, password resets | Free tier is enough at launch. |
| Monitoring | Know before customers do | Free tiers exist (`docs/deploy/MONITORING.md`). |

### Why scheduled functions alone are not enough
- Netlify **scheduled functions have a 30 second limit**; **background functions run up to 15 minutes** and need a paid plan
  ([scheduled](https://docs.netlify.com/build/functions/scheduled-functions.md), [background](https://docs.netlify.com/build/functions/background-functions.md)).
- Our discovery job is budgeted at 20 minutes per run and resumes on the next run, and `/api/cron` declares `maxDuration = 300`.
  Neither fits a function. Fulfilment and retry (short, bounded batches of 50 orders) can run from `netlify/functions/cron-tick.mjs`.
- **Conclusion:** use a tiny always-on worker for `discover` and `sync` once the catalogue is more than a few thousand listings.
  Scheduled functions are an acceptable zero-server start for fulfilment/tracking only. **Untested:** whether Netlify keeps running the
  invoked `/api/cron` function after the scheduled function stops waiting. Verify with one real run before relying on it.

## 2. Sizing assumptions (stated, partly measured)

- **Measured** (local simulated catalogue, `smash_w1_sim`, 100,000 products): about 854 bytes per Product row and 240 bytes per Variant row including indexes.
  That is a floor: real products carry descriptions, image lists and supplier rows.
- **Assumed** all-in 3 to 6 KB per listing (product + variants + supplier listing + search index). So about 0.15 to 0.3 GB at 50k listings and
  3 to 6 GB at 1M. Orders and customers add little until tens of thousands of orders. **Re-measure with the 1M simulated benchmark before choosing a database size.**
- Traffic model (assumed, not measured). Launch: 300k requests/month, 20 GB egress. Growth: 3M requests, 150 GB. Scale: 20M requests, 1 TB.
  A request is any page, API call or static asset Netlify serves. Average function time 150 ms at 1 GB.

## 3. Component prices found

### Web: Netlify (credit plans)
Source: [netlify.com/pricing.md](https://netlify.com/pricing.md), fetched 2026-12-06.
- Free $0, 300 credits (projects pause when credits run out). Personal $9, 1,000 credits. Pro $20 with unlimited members, **3,000 credits** (cut from 5,000 in July 2026, [changelog](https://www.netlify.com/changelog/updates-credit-based-personal-and-pro-plans.md)). Higher Pro tiers up to 20,000 credits exist; **their prices are UNCONFIRMED**.
- Credit costs: production deploy 15; compute 10 per GB-hour; bandwidth 20 per GB; web requests 2 per 10k.
- Extra credits (auto recharge, off by default): Personal 500 for $5, Pro 1,500 for $10.
- Netlify Database is listed as a Free-plan feature with **no separate price found: not evaluated**.

Credit use under the assumed traffic (arithmetic, not a quote):

| Tier | Requests | Egress | Function GB-h | Deploys | Credits | Cheapest fit |
| --- | --- | --- | --- | --- | --- | --- |
| Launch | 300k = 60 | 20 GB = 400 | 12.5 = 125 | 20 = 300 | **885** | Personal $9 |
| Growth | 3M = 600 | 150 GB = 3,000 | 125 = 1,250 | 30 = 450 | **5,300** | Pro $20 + 2,300 extra credits (2 packs, $20) = **$40** |
| Scale | 20M = 4,000 | 1 TB = 20,000 | 833 = 8,330 | 30 = 450 | **32,780** | Pro, extra credits at pack rate = about **$220** (upper bound; a bigger Pro tier is probably cheaper but unpriced) |

Bandwidth dominates. Supplier product images use `images.remotePatterns: **`, so the Next image optimiser runs in functions and counts as compute and egress.
If egress is the cost driver at scale, front images with a cheaper CDN or serve the storefront from a VPS (Option C). **Image-optimiser billing on Netlify was not confirmed.**

### Database
| Option | Price (source) | Notes |
| --- | --- | --- |
| **Neon** Launch | $0.106 per CU-hour, storage $0.35/GB-month, no monthly minimum; Scale plan $0.222/CU-hour. A CU is about 4 GB RAM ([neon.com/docs/introduction/limits](https://neon.com/docs/introduction/limits), [withorb summary](https://www.withorb.com/pricing-atlas/neon)) | Scales to zero after 5 idle minutes, **but the worker polls every 2 minutes, so compute never suspends**. Budget 24/7: 0.25 CU = about $19/mo, 0.5 CU = $39, 1 CU = $77, 2 CU = $155, plus storage. |
| **Supabase** Pro | $25/month per organisation includes $10 compute credit and 8 GB disk; extra disk $0.125/GB; egress 250 GB included then $0.09/GB; compute is per project and always on: Small is $15/mo (net $5 after the credit) ([supabase.com/pricing.md](https://supabase.com/pricing.md), [compute docs](https://supabase.com/docs/guides/platform/manage-your-usage/compute)) | Simplest flat price for launch. Larger compute sizes: Small $15 and XL $210 confirmed; **the sizes between were not confirmed**. |
| **Railway** Postgres | Usage billed: RAM about $10/GB-month, CPU about $20/vCPU-month, volume about $0.15/GB-month, egress $0.05/GB; Hobby $5/month includes $5 of usage ([railway.com/pricing](https://railway.com/pricing), [docs.railway.com/pricing](https://docs.railway.com/pricing)) | A 1 GB Postgres service with a 10 GB volume is roughly $10 to $15 of usage (estimate). Self-managed backups. |
| **Fly.io** Managed Postgres | Basic 1 GB listed at $38 plus storage about $0.28/GB ([fly.io/learn/paas-pricing-compared](https://fly.io/learn/paas-pricing-compared/)) | Dearer than self-hosting; only one figure seen, **UNCONFIRMED for other sizes**. |
| **Self-host** on a VPS | See VPS row below | Cheapest by far at 1M listings; you own patching, tuning, failover and backups. |

### Always-on worker
| Option | Price (source) | Verdict |
| --- | --- | --- |
| **Fly.io** shared-cpu-1x | 256 MB $2.19/mo, extra RAM $6/GB-mo (so 512 MB about $3.7, 1 GB about $6.7), effective 2026-10-01 ([fly.io/pricing-update](https://fly.io/pricing-update/), [beam.cloud](https://www.beam.cloud/blog/fly-io-pricing)) | Good: pay per second, Dockerfile deploy. The worker needs at least 512 MB (Node + Prisma + tsx). |
| **Railway** | Hobby $5/month min, usage-based as above | Good: worker idle at about 150-250 MB is roughly $3 to $5 of usage (estimate). |
| **VPS** (Hetzner) | 2 vCPU / 4 GB: about EUR 6 to 7 (about $7 to $8) with IPv4 in mid-2026, but sources disagree (EUR 2.99 in March, EUR 3.99 + 0.50 IPv4, EUR 5.99 after the June 2026 increase) and cheap plans were reported sold out in places ([Better Stack](https://betterstack.com/community/guides/web-servers/hetzner-cloud-review/), [bitdoze](https://www.bitdoze.com/hetzner-cloud-cost-optimized-plans/)). **UNCONFIRMED: check hetzner.com/cloud on the day.** | Cheapest if you will run Docker or systemd yourself. |
| Netlify scheduled/background functions | Within the credit plan | Only for short jobs (see section 1). |

### Others
- **Email:** Resend Free 3,000/month (100/day cap), Pro $20 for 50,000, overage $0.90 per 1,000 ([resend.com/pricing.md](https://resend.com/pricing.md)). Amazon SES was quoted at about $0.10 per 1,000 by a third party; **not verified**.
- **Backups storage:** Backblaze B2 $6.95/TB-month, first 10 GB free, egress free up to 3x stored data ([backblaze.com/pricing.md](https://www.backblaze.com/pricing.md)). A 6 GB encrypted backup set costs $0.
- **Payments:** Stripe 2.9% + 30 cents per successful domestic card payment, +1.5% international, $15 per dispute ([stripe.com/pricing](https://stripe.com/pricing)). Stripe Tax and Radar fees were **not confirmed**. This is a cost of sales, not hosting.
- **Monitoring:** UptimeRobot free 50 monitors at 5-minute intervals, but free is reported as non-commercial since December 2024 and has no webhooks, so check its terms ([uptimerobot.com/pricing](https://uptimerobot.com/pricing/), [third-party summary](https://dev.to/r0tten0x/uptimerobot-free-plan-in-2026-the-limits-thatll-actually-bite-you-445g)). Paid Solo from about $7 to $8. Healthchecks.io free tier was not confirmed in search; **verify** before relying on it.
- **Domain:** about $10 to $15 per year at any registrar (**not researched**).

## 4. Monthly cost tiers

Three stacks. All include the app, database, worker, backups, email and basic monitoring. Stripe fees excluded.

### Option A: Netlify web + managed database + small worker (**recommended path**, matches how you deploy)
| | Launch (50k listings, light traffic) | Growth (about 250k listings) | Scale (1M listings) |
| --- | --- | --- | --- |
| Netlify | Personal $9 | Pro + extra credits about $40 | Pro + extra credits up to about $220 (upper bound) |
| Database | Supabase Pro $25 (8 GB incl.) | Neon 0.5 CU 24/7 about $39 + 2 GB = **$40** or Supabase Pro + Small compute $30 | Neon 2 CU about $155 + 6 GB $2 = **$157**; Supabase size unconfirmed |
| Worker | Fly or Railway about $4 to $7 | about $7 (1 GB) | about $7 to $14 (1-2 GB) |
| Email | $0 (Resend free) | $0 to $20 | $20 |
| Backups (B2) | $0 | $0 | $0 to $1 |
| Monitoring | $0 | $0 to $8 | $8 |
| **Total** | **about $38 to $41** | **about $90 to $115** | **about $250 to $430** |

### Option B: cheapest practical, one VPS runs everything (web, worker, Postgres) via `docker-compose.yml`
| | Launch | Growth | Scale |
| --- | --- | --- | --- |
| Server | 2 vCPU / 4 GB about $8 | 4 vCPU / 8 GB about $12 to $15 | 8 vCPU / 16 GB about $20 to $30 (plans UNCONFIRMED) |
| Backups, email, monitoring | $0 | $0 to $20 | about $20 to $30 |
| **Total** | **about $8** | **about $12 to $35** | **about $40 to $60** |

Trade-off: no autoscaling, no managed failover, you patch and monitor the machine. A single VPS is a single point of failure for orders; the backup and restore-test routine is mandatory here.

### Option C: Netlify web + self-hosted database and worker on one small VPS
Netlify bill as in Option A, VPS $8 to $15 for Postgres + worker, no managed database fee. Cheapest hybrid, but Netlify's Lambda region must be near the VPS and the database must accept connections from Netlify (no fixed IPs; use a pooler such as PgBouncer and TLS, and a strong password). **Untested.**

## 5. Recommendation

1. **Launch:** Option A with the free Netlify plan only for rehearsal (it pauses at 300 credits, which a live store will hit), Personal ($9) for the real launch, Supabase Pro ($25) for the database, and the worker on Fly.io or Railway (about $4 to $7). About $40 per month. Everything is prepared in this repo; nothing is bought until you decide.
2. **Growth:** move the database to Neon or a bigger Supabase compute when the Alerts page or slow-query logs show pressure. Remember the worker keeps Neon awake, so budget it as always-on.
3. **Scale (several hundred thousand to 1M listings):** re-price Option B/C before paying Netlify egress. At 1M listings the database working set and image bandwidth, not the web tier, set the bill.
4. **Always:** B2 for off-site encrypted backups, free uptime check plus a dead-man's-switch for the worker and backups, Resend free until about 100 emails per day.

## 6. Caveats
- Prices were read from vendor pages and third-party summaries on 2026-12-06; third-party pages can be stale. Hetzner figures conflict between sources.
- The traffic and per-listing storage figures are assumptions. The credit arithmetic is only as good as those.
- Netlify's Prisma/Lambda bundling (`netlify.toml` `included_files`), the scheduled-function-to-cron hand-off, and Next image optimisation billing were **not tested or confirmed**.
- Docker and Fly/Railway deployment files were not run here; see `docs/deploy/DEPLOY.md` for what was and was not verified.
- Taxes (VAT/sales tax on the vendors' own invoices), domain, and Stripe Tax are excluded.
