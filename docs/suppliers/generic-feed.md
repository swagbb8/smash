# Generic feed connector

For any supplier that provides a CSV, JSON or XML product feed (Wholesale2B, Inventory Source supplier feeds, GreenDropShip,
Europa Sports, AutoDS-style exports, a supplier's own spreadsheet).

- Transport: hardened fetch (HTTPS only, no URL credentials, public addresses only checked at connect time, redirect re-check, 50 MB cap, 60 s timeout). Optional `Authorization` header stored encrypted.
- XML is read by a restricted parser (no DOCTYPE/ENTITY).
- Mapping screen: `/admin/connections/mapping/<code>`. Pick columns from the downloaded file, choose a preset (Google Merchant XML, Shopify product CSV, simple CSV), see a dry-run preview with skipped-row and missing-column warnings, then save.
- Mapping supports: grouping rows into variants (`groupField`, `optionFields`), several images, decimal-comma prices, `12.50 USD` style prices, text stock ("in stock"), a price multiplier (currency or adjustment), a flat shipping estimate, restricted/recalled flags.
- Unknown stock text counts as 0, never as available. Without a shipping estimate no freight quote is given.
- Feeds cannot receive orders or tracking: fulfilment stays manual.
- Import is paged by row offset and resumable.
