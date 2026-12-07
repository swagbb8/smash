# Tax integration plan (compliance side)

Ownership: the **returns/checkout worker owns checkout tax** (rate calculation, Stripe Tax or the
`quoteSalesTax` table in src/lib/tax/sales-tax.ts, what is charged, refunds of tax). Compliance owns only the product
tax classification.

## What exists (this branch)

- `Product.taxCode String?` — a Stripe product tax code (`txcd_` + 8 digits) or null. Editable on the compliance
  review form; validated by `TAX_CODE_PATTERN`.
- `taxCodeForProduct({ taxCode, categorySlug, parentSlug })` in src/lib/tax/tax-codes.ts — returns the product's
  code, else a department default, else `null`.
- `DEPARTMENT_TAX_CODES` is deliberately **empty**. No tax code is invented here; Stripe's code list was not
  re-verified in this session.

## Contract for the checkout worker

1. When building Stripe Checkout line items, call `taxCodeForProduct()` per line and, when it is not null, send it as
   the line's `product_data.tax_code`. When it is null, send nothing (the Stripe account's default tax code applies).
2. Do not hard-code taxability by department in checkout; put any department default into `DEPARTMENT_TAX_CODES`
   so the product page, admin and checkout agree.
3. Age-restricted items: `Product.ageRestriction` is set for high-caffeine and other adult-only items. Checkout does
   not yet ask for age confirmation; if the owner decides it must, checkout should read the max `ageRestriction` of
   the cart lines (open issue below).
4. Prop 65: `Product.prop65Warning` is shown on the product page. If the owner/counsel decides the warning must also
   appear before purchase for California addresses, checkout should show it for lines that have one.

## Owner tasks (nexus and registration) — needs owner / tax adviser

- [ ] Decide on a tax engine: Stripe Tax (needs Stripe account settings: origin address, registrations) or a manual
      rate table for registered states only.
- [ ] Register for sales tax in the home state before taking real orders (Illinois if that is where the business is
      based; confirm with an adviser). Record the registration in Stripe Tax or the `registeredStates` list.
- [ ] Track economic nexus thresholds per state as sales grow (most states set a sales and/or transaction-count
      threshold); register in each state once crossed. Stripe Tax has threshold monitoring if used.
- [ ] Marketplace/drop-ship specifics: decide who is the retailer of record, and collect resale certificates from
      suppliers where a state requires them, so suppliers do not charge you tax on wholesale purchases.
- [ ] Choose tax codes for food (groceries), dietary supplements, energy drinks (some states treat them as soft
      drinks or supplements depending on the label), clothing and pet food, and fill `DEPARTMENT_TAX_CODES`.
- [ ] Filing calendar and who files (owner, accountant, or a filing service).

None of the above is a legal or tax conclusion; it is the list of decisions the code is waiting on.
