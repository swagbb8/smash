# Supplier integrations

Honest status vocabulary used in the connection center (`/admin/connections`):

| Label | Meaning |
| --- | --- |
| Not connected | No credentials saved. |
| Connected-untested | Credentials saved, but no passing "Test connection" yet. |
| Verified | The last "Test connection" made a real, read-only call to the supplier and it succeeded. Set only by that test; never by the code existing. |
| Test failed | The last test failed. The supplier cannot be enabled. |

**Every adapter below was written from official documentation and proven only with recorded fixtures transcribed from
those docs. No adapter has been run against a live API (no credentials were available). The first real proof is your own
Test connection.** Fixtures: `src/lib/__tests__/fixtures/suppliers.ts`. Safety defaults: no adapter creates a charge unless
you switch an explicit flag on (see "Orders" column).

## Comparison

| Supplier | Departments | Auth | Catalogue | Orders / safety default | Tracking | Rate limit | Cost to you | Status in code |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| [Printful](printful.md) | Apparel, home, accessories (POD) | Bearer private token (+ `X-PF-Store-Id` for account tokens) | Sync products of your store, offset cursor | Draft order unless `autoConfirm` | `GET /orders/{id}` shipments | 120 req / 60 s | No API fee; per-order product + shipping | Built, fixtures only |
| [Printify](printify.md) | Apparel, home, accessories (POD) | Bearer personal token, `User-Agent` required | Shop products, page cursor (max 50) | On-hold order unless `autoSubmit`; 409 = idempotent replay | `GET orders/{id}.json` shipments | 600/min, catalog 100/min | Free plan; Premium plan optional | Built, fixtures only |
| [BigBuy](bigbuy.md) | Electronics, home, toys, sports, beauty, pets, tools, auto | Bearer API key (issued on request) | Per first-level taxonomy, resumable | `check` always; `create` only with `allowOrders` | `GET /rest/tracking/order/{id}` | single 1/s; bulk ~10/h each | Per order; EUR prices (needs FX rate) | Built, fixtures only |
| [Supliful](supliful.md) | Supplements, powders, beauty | Bearer API key (Pro plan) | `GET /v1/products`, API cursor | Refused unless `allowOrders`; `testMode` for rehearsal | `GET /v1/orders/{id}` shipments | not documented | Pro plan; per order | Built, fixtures only |
| CJdropshipping | Most departments | API key to access token | Existing adapter | Existing (`payType=3`) | Not verified | 1-6 req/s | Free account | Built earlier; tracking unverified |
| [Generic feed](generic-feed.md) | Any | Optional Authorization header | CSV / JSON / XML with mapping UI, grouped variants, cursor | Cannot order (manual) | None | n/a | Whatever the supplier charges | Built, tested |
| Wholesale2B, Inventory Source, GreenDropShip, Europa Sports | Many | Feed URL | Via generic feed | Manual | None | n/a | Paid plans | Feed only |
| Spocket, Syncee, Zendrop, Doba | Many | none public | none | none | none | n/a | Paid plans | Not integrated: no public API docs found |
| Eprolo | Many | API doc sent privately by support | none | none | none | n/a | Free platform | Not integrated: request the API document |
| Faire | Gifts, home, beauty | Public API is for brands, not retailers | none | none | none | n/a | Free | Not integrated |
| SaleHoo | Directory | n/a | n/a | n/a | n/a | n/a | Membership | A directory, not a supplier |
| dropXL, Rocktomic, Muscle Foods USA | Various | none confirmed | none | none | none | n/a | various | Not integrated (earlier research) |

Departments requested but without a confirmed API supplier yet: **grocery / food-adjacent** and **energy drinks** (no
legitimate dropship API found; Supliful covers powders and supplements; food and beverages also need FDA labelling and
compliance review before any listing), **automotive and tools** (BigBuy, CJ, Inventory Source feeds).

## Behaviour common to all API adapters

- One shared client (`src/lib/supplier/http.ts`): fixed https base URL, minimum spacing and per-endpoint buckets, retry of
  429 and 5xx with exponential backoff and `Retry-After`, no blind retry of a mutating call that may have been processed,
  errors that never contain headers or tokens. If a rate window would need a long sleep it stops with a retryable error and
  the importer keeps its cursor.
- **Catalogue import** is uncapped and resumable: adapters implement `listCatalogPage(cursor, pageSize)`; the importer
  stores `Supplier.importCursor` after each page, so the worker's 20-minute budget or a rate-limit stop resumes
  where it left off.
- **Inventory/price sync** uses `getProduct` per listing (existing sync job). Open issue: for large catalogues a batch
  refresh would be cheaper.
- **Orders** are idempotent per supplier (external id lookup, 409 replay, or idempotency header). Credentials are stored in the
  AES-GCM envelope and are never sent to the browser.
- Mock/sandbox products stay separate from real ones (unchanged).

## What the owner must do

See each supplier page. Common to all: set `SECRETS_KEY`, create the supplier account, paste credentials in the connection
center, press **Test connection**, then **Enable**. Nothing is imported or ordered before that.
