# Research notes (what was found, 2026-12-06)

Official sources actually read: Printful docs; Printify docs and openapi.json; BigBuy Swagger and guide PDF; Supliful developer site and openapi.json; Eprolo API page; Inventory Source API pages; Faire developer redirect.

- Spocket: `spocket.co/api` returns 404; no public developer API found.
- Syncee: `syncee.com/api-documentation` is a login-gated app page; no endpoint documentation reachable.
- Zendrop: no public API documentation found.
- Doba: developer pages returned 403 from this environment; unverified.
- Eprolo: https://eprolo.com/eprolo-api/ says the API document is sent by your account support rep on request. Cannot be implemented from public sources.
- Inventory Source: reseller API access requires a Flxpoint signup (https://www.inventorysource.com/api/); their supplier feeds work through the generic feed adapter.
- Faire: the public API (https://developers.faire.com/docs) is for brands; V1 is no longer supported. Not a retailer sourcing API.
- Wholesale2B: feeds on a paid plan; no public API docs were found.
- SaleHoo: directory only.
- AutoDS: a tooling platform, not a supplier; supplier feeds it produces can use the generic feed.
- Grocery/food and energy drinks: no legitimate dropship API found. These need food-labelling and compliance review.

## Supplier sweep, 7 December 2026

Checked with web research only (no accounts opened). "Not verified" means it could not be confirmed.

**Free, connectable once the owner opens an account**
- AliExpress Dropshipping API: free developer app; adapter built (fixtures only). Needs app approval and the owner's authorisation.
- Eprolo: free, API docs sent privately after signup. 1M+ products, US warehouse.
- Banggood: free API (stock, prices, orders) after approval; bound to the shop domain and a whitelisted server IP. Mixed reviews.
- HyperSKU: free; "Open API" advertised, docs not public.
- Essential Pet Products: data feeds for approved drop-ship retailers (generic feed).
- Kole Imports: daily feed and API for account holders; current terms not verified (generic feed).
- Matterhorn: free XML/CSV feeds; ships from Poland, so US delivery is slow (generic feed).
- TeleDynamics: dealer API, no public docs.

**Free print-on-demand (needs designs before it adds products):** Gelato, Gooten, SPOD/Spreadconnect, Prodigi, Apliiq, CustomCat, Teelaunch, Dreamship. All have free accounts and order APIs; Printful and Printify adapters already exist.

**Paid (needs the owner's approval):** GreenDropShip $149/yr; Wholesale2B $99.99/mo for feeds/API; Inventory Source $199/mo ($299/mo with orders); Doba $142.67/mo for API; BigBuy about €89/mo + €89 setup (third-party figure); vidaXL about €30/mo; BrandsGateway €395/mo for API/CSV; Avasam from $35.99/mo.

**Skipped**
- Shewin, Trendsi, Temecula Coffee Roasters: Shopify app only, no feed or API for a custom store.
- DSers: an AliExpress order tool, no public API for custom stores.
- Wholesale Central: a directory, not a supplier.
- Dropshipzone (Australia only), Dropship Direct (UK).

Energy drinks, supplements and Pokémon cards: still no free authorised dropship source found (see above). Food, drinks and supplements from any supplier stay held by the compliance gate until labels are reviewed.
