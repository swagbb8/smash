# SMASH test and scale report (2026-12-07)

Every number here was measured in this sandbox: 2 vCPU, 8 GB RAM, PostgreSQL 16 on the same machine, `next start` production build. Benchmark data is **simulated** (scripts/simulate-catalog.ts, database `smash_w9_bench`, flagged as sandbox data). Real hosted numbers will differ: a managed database over the network adds a few ms per query, while a larger instance would be faster.

## Automated tests
- Unit/integration: 43 files, 677 tests, all passing (`npx vitest run`).
- Browser (playwright-core + Chrome, phone 390x844 and desktop): account, automation, compliance, customer, forms, journey, notifications, page sweep (no console errors, no horizontal overflow, tap targets), PWA/offline, returns/support, setup wizard, suppliers. All pass under `scripts/verify-all.sh`.
- Real process crash test (`e2e/worker-crash.mjs`): worker killed with SIGKILL mid-job, the second worker recovers the job after lease expiry.

## Failure simulation (src/lib/__tests__/resilience.test.ts and others)
Covered and passing: database connection loss and reconnect, supplier timeouts/5xx/malformed feeds, Stripe webhook replay/duplicate/out-of-order, worker killed mid-job, double-submitted checkout (idempotent), last-unit oversell race (stock reservation), concurrent coupon redemption, concurrent refunds, auth throttling, SSRF and oversized feeds.

## Scale benchmark: 1,000,000 simulated products (950,000 sellable), DB 2.1 GB
Database-layer timings via the app's own query code, warm cache, p50 / p95 in ms.

| Query | 100k | 1M before fixes | 1M after fixes |
| --- | --- | --- | --- |
| Product page data | 3.6 / 9.1 | 4.6 / 7.7 | 6.6 / 184 (one cold outlier) |
| Unfiltered page 1 | 47 / 53 | 225 / 338 | 361 / 387 |
| Text search | 42 / 57 | 482 / 663 | 588 / 680 |
| Category page | 47 / 59 | 403 / 502 | **106 / 115** |
| Category + price filter | 118 / 154 | 2,087 / 2,986 | **~450 (12-run series 397-656)** |
| Price sort, page 1 | 406 / 532 | 3,174 / 3,981 | **353 / 374** |
| Deep page 1,979 | 200 / 259 | 721 / 863 | 687 / 738 |
| Last pages | 222 / 266 | 1,511 / 1,635 | **328 / 361** |
| Full slug walk for sitemaps (950k URLs, 19 files) | 213 | 1,702 | 2,009 (total, once per sitemap build) |
| Import upsert per product | | 27-33 ms | |

HTTP through `next start` at 1M (before the category fix): product page 19 / 40 ms; search, category and deep-page pages 520-740 ms p50.

### Fixes made (justified with EXPLAIN ANALYZE)
1. `Product.minPriceCents`, kept exact by statement-level triggers on Variant, plus partial indexes for price sorts (migration 20261207210000_scale_indexes): price sort 3.2 s to 0.35 s.
2. Composite partial index (trendScore DESC, id) for the default order, and reading the back half of the catalogue in reverse: last pages 1.5 s to 0.33 s.
3. `(priceCents, productId)` index on Variant for the price filter.
4. Category ids are resolved first and inlined as validated literals. The inline recursive CTE was estimated at 200 rows and forced a full scan, and as bind parameters Postgres switched to a generic plan after five runs (2.2 s). Category page 650 ms to 106 ms; category + price 2.2 s to ~0.45 s.

### What is still slow at 1M (honest limits)
- Every listing query runs an exact `count(*)` for the page count. At 950k sellable rows the unfiltered count costs ~350 ms and text search ~600 ms. At the 50-100k launch target all listing queries are under ~250 ms.
- If the catalogue grows past ~300k sellable products, the next step is an estimated or capped count ("10,000+ results"). That needs a UI change, so it was not made now.
- None of this was measured on the production host. Re-run `scripts/bench-scale.ts` against a copy of production before scaling past 100k.
