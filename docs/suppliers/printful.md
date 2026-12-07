# Printful

- Signup: https://www.printful.com/auth/signup. Developer docs (read for this adapter): https://developers.printful.com/docs/
- Auth: `Authorization: Bearer <private token>` from the Developer Portal. Account-level tokens also need `X-PF-Store-Id`.
- Rate limit: 120 requests / 60 s; 429 with `Retry-After`; headers `X-RateLimit-*`. Shipping rates drop to 5 / 60 s above 100 items (we send 1).
- Fees: no API fee. Orders are charged to the card on file when confirmed. Catalogue prices per variant: `GET /products/{id}`.
- Endpoints used: `GET /store/products` (offset/limit, max 100), `GET /store/products/{id}`, `GET /products/{id}`,
  `GET /store/variants/{id}`, `POST /shipping/rates`, `GET /orders/@{external_id}`, `POST /orders?confirm=`, `GET /orders/{id}`, `DELETE /orders/{id}`.
- Sellable items are the sync products in your store (your designs). The blank catalogue alone has no designs.
- Orders are created as **drafts** (`confirm=false`) unless `autoConfirm=true`. Retried requests look up `external_id` first.
- Status mapping: draft/pending/inprocess/archived -> PENDING; partial/fulfilled -> SHIPPED (Printful reports shipment, not delivery); onhold/failed -> EXCEPTION; canceled -> CANCELLED.
- Not implemented: webhooks (`package_shipped`), v2 endpoints (sync products are v1 only), mockup generation.
- Unverified until a live test: paging parameter names on `/store/products` (docs describe a `paging` object and generic offset/limit), and the US shipping quote uses a representative state (IL).
- Owner steps: create account and store, add designed products, create private token (orders, sync_products), paste, Test, Enable.
