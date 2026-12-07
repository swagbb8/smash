# Compliance controls (engineering)

These are engineering controls. They reduce the chance of listing something unsafe or prohibited. They are **not**
legal advice and do not make the store legally compliant. Everything that needs a decision by the owner or a lawyer
is in [OWNER_LEGAL_REVIEW.md](OWNER_LEGAL_REVIEW.md).

## How sellability is decided

`Product.complianceStatus` is the single switch. `sellableProductWhere()` / `sellableProductSql()`
(src/lib/storefront/visibility.ts) only return `CLEARED` products, so search, product pages, cart, checkout and
recommendations all inherit it. The owner's Publish button refuses non-cleared products, and fulfilment puts a paid
order on hold instead of submitting a `BLOCKED` or `QUARANTINED` product to a supplier.

| Status | Set by | Cleared by |
| --- | --- | --- |
| `HELD` | unmapped supplier category; ingestible gate failure; ingestible-looking text in a general department | completing the data, mapping the category, or an audited override (ingestible inference only) |
| `BLOCKED` | never-sell rule match | HARD rules: only by changing the product data (e.g. removing a disease claim). REVIEW rules: audited owner override |
| `QUARANTINED` | recall match (UPC, brand + name, or strong name match) | owner dismisses the match with a note; a confirmed match stays blocked |

`refreshProductCompliance()` (src/lib/compliance/evaluate.ts) recomputes the status from stored product data. Import
(both the keyword path and the catalogue-cursor path go through `upsertDetail`), sync, admin edits, category mapping
and recall resolution all call it. New products are created `HELD` and evaluated in the same request, so a new product
is never briefly sellable.

## Modules

| File | What |
| --- | --- |
| src/lib/catalog/taxonomy.ts, seed-taxonomy.ts | 15 departments + subcategories, ingestible kind per node, supplier-name aliases; idempotent seeding |
| src/lib/catalog/category-mapping.ts | supplier category → taxonomy; unmapped queue; mapping re-checks existing products |
| src/lib/compliance/gate.ts | ingestible gate (food, supplement, energy drink, pet food) |
| src/lib/compliance/never-sell.ts | prohibited/restricted rules (HARD/REVIEW) and the override audit trail |
| src/lib/compliance/claims.ts | disease-claim filter, supplement disclaimer text |
| src/lib/compliance/recalls/* | openFDA + CPSC feeds, matching, quarantine, owner resolution |
| src/lib/compliance/product-page.ts, src/components/ProductSafetyPanel.tsx | product-page safety fields |
| src/lib/tax/tax-codes.ts | product tax-code field helpers (see TAX_INTEGRATION.md) |
| src/app/admin/compliance/* | review queue, category mapping, recalls, rules and overrides |

## Ingestible gate: required fields

| Check | Food | Supplement | Energy drink | Pet food |
| --- | --- | --- | --- | --- |
| Ingredients | yes | yes | yes | yes |
| Allergen statement (list, or verified none) | yes | yes | yes | no |
| Facts panel (structured rows or image) | Nutrition Facts | Supplement Facts | yes | guaranteed analysis |
| Net quantity | yes | yes | yes | yes |
| Manufacturer or importer | yes | yes | yes | yes |
| FDA-style disclaimer | | yes (standard wording auto-filled, editable; an incomplete edit fails) | | |
| Caffeine mg per serving (0 allowed) | | | yes | |
| Age flag reviewed | | yes | yes | |
| Age 18+ when caffeine >= 150 mg/serving (owner policy, `CAFFEINE_AGE_RESTRICT_MG`) | any kind | | | |

Unknown is never treated as "declared": a supplier must send `allergens: []` (or the owner must tick the box) to state
"no allergens".
