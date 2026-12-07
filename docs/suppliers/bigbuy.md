# BigBuy

- API page and key request: https://www.bigbuy.eu/en/api_bigbuy.html. Docs read for this adapter: Swagger https://api.bigbuy.eu/rest/doc.json (UI at https://api.bigbuy.eu/rest/doc) and the guide https://www.bigbuy.eu/public/doc/Guia_API_BigBuy_EN.pdf
- Auth: `Authorization: Bearer <API key>`; sandbox host `https://api.sandbox.bigbuy.eu`.
- Rate limits (from the spec): single calls 1/s; bulk `products`, `productsvariations`, `productsimages`, `productsstock*` 10 per hour; `productsinformation` 24/h; `taxonomies` 5/h.
  A catalogue walk loads one first-level taxonomy at a time (6 bulk calls) and the importer resumes next run when a limit is reached.
- Prices are EUR: the connection requires an EUR to USD rate. Ships mostly from Spain: check delivery times before enabling for US customers.
- Orders: `POST /rest/order/check.json` always runs first; `POST /rest/order/create.json` only when `allowOrders=true` (orders are charged on creation, payment method `moneybox`).
  Idempotency via `GET /rest/order/reference/{ref}.json`. The API has **no cancellation endpoint**.
- Tracking: `GET /rest/tracking/order/{id}.json`; falls back to `GET /rest/order/{id}.json`.
- Unverified until a live test: the `page` base for bulk endpoints (we avoid paging and slice locally), field shapes of single-order reference lookup, option labels (variants are labelled by SKU; attribute names are not fetched).
