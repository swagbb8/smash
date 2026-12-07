# Printify

- Signup: https://printify.com/app/auth/signup. Docs and OpenAPI (read for this adapter): https://developers.printify.com/ and https://developers.printify.com/openapi.json
- Auth: `Authorization: Bearer <personal access token>` (My Profile > Connections, valid one year) and a `User-Agent` on every request.
- Rate limits: 600 requests/min global, catalog 100/min, publishing 200 per 30 min; 429 on excess. Keep errors under 5% of calls.
- Fees: free plan; Premium lowers product cost; orders are charged on production.
- Endpoints used: `GET /v1/shops.json`, `GET /v1/shops/{id}/products.json` (page, limit max 50), `GET .../products/{pid}.json`,
  `POST .../orders/shipping.json`, `POST .../orders.json`, `POST .../orders/{id}/send_to_production.json`, `GET .../orders/{id}.json`, `POST .../orders/{id}/cancel.json`.
- Cost and price are integer cents. `externalVariantId` is `<productId>:<variantId>`.
- Orders are created on hold; sent to production only with `autoSubmit=true`. A 409 duplicate `external_id` returns the existing order id (documented), making retries idempotent.
- Statuses (docs): on-hold, pending, sending-to-production, in-production, canceled, fulfilled, partially-fulfilled, payment-not-received, has-issues.
- Not implemented: webhooks, product creation/publishing, Printify Express and Economy shipping choices (standard only).
