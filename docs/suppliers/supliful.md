# Supliful

- Signup / stores: https://supliful.com/stores. API overview https://supliful.com/api. Docs read for this adapter: https://developers.supliful.com and the OpenAPI document served at `https://public-api.supliful.com/v1/openapi.json`.
- Auth: `Authorization: Bearer <key>` (or `x-api-key`). Key issued per store connection in the Supliful app; API included with the Pro plan or higher.
- Endpoints used: `GET /v1/me` (connection test, no side effects), `GET /v1/products` (limit, cursor), `GET /v1/products/{id}`, `POST /v1/orders` (header `idempotency-key`), `GET /v1/orders/{id}`, `POST /v1/orders/{id}/cancel`.
- Rate limits are not documented; the adapter paces to 5 req/s and honours 429.
- Cost basis: the API exposes only `retailPrice`; the adapter uses it as cost (conservative). Confirm wholesale pricing in Supliful.
- No shipping-rate endpoint: set `shippingEstimateUsd`, otherwise listings stay unpublished.
- Orders: new orders are cancellable for about two hours, then accepted. Refused unless `allowOrders=true`; `testMode=true` creates `test_` orders that charge nothing (documented sandbox path).
- Webhooks (order.*, product.*) exist, signed with HMAC-SHA256 (`X-Supliful-Signature`); not implemented here (polling covers it).
- Compliance: supplements are regulated products; keep the ingestible compliance gate enabled and have claims reviewed.
