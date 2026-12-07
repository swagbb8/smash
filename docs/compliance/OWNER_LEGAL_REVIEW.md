# Needs owner / legal review

Nothing in this codebase is a legal determination. The items below are decisions or wording that the code leaves to the
owner and a lawyer (and, for tax, an accountant). Until they are done, the safe defaults described here apply.

## Product categories and claims
1. **Never-sell list scope** (src/lib/compliance/never-sell.ts). HARD (no override): weapons, ammunition, tobacco/nicotine/
   vape, alcohol, prescription and controlled drugs (incl. cannabis, THC, CBD, kratom), SARMs/steroids/unapproved drug
   ingredients, disease/drug claims, supplier recall flag. REVIEW (override with audited reason): counterfeit terms,
   protected brand names, knives/blades, hazmat (lithium batteries, pesticides, fireworks), medical devices. Confirm the
   lists, especially CBD/hemp, knives, pepper spray, lithium batteries and medical devices, which vary by state and carrier.
2. **Keyword screening has false negatives and false positives.** A clean screen does not mean an item is legal to sell.
3. **Disease-claim patterns** (claims.ts) are a heuristic for FDA's structure/function vs disease-claim line. Have
   counsel review the pattern list and any supplement copy you write yourself.
4. **Supplement disclaimer wording** (`SUPPLEMENT_DISCLAIMER`) uses the standard FDA-style text. Confirm wording and
   placement (it is shown at the end of the product information section).
5. **Protected brands**: overriding needs proof of authorised resale. Decide what proof you accept and keep it on file.

## Food, supplements, energy drinks, pet food
6. Required fields in the gate (see README.md) are an engineering minimum, not the full labelling law (FDA food
   labelling, supplement labelling, AAFCO/state pet food rules). Confirm whether more is required for your listings.
7. **Caffeine/age policy**: `CAFFEINE_AGE_RESTRICT_MG = 150` and 18+ are owner policy defaults, not legal thresholds.
   Decide the threshold and whether any state or carrier rule applies.
8. **Age verification at checkout** is not implemented. The product page shows "Adults only" text only.
9. **Expiry dates and lot numbers** are not tracked for dropshipped ingestibles (the older ingestible.ts checker
   requires them but is not wired into import). Decide whether suppliers must guarantee minimum shelf life.
10. **Allergen statement**: the page says "No allergens declared by the supplier" when the supplier states none.
    Confirm this wording.

## Prop 65 and product safety
11. **Prop 65**: the field exists and is displayed when set. Whether a product needs a warning, and the exact text, is an
    owner/counsel determination per product. No product gets one automatically.
12. **Recalls**: matching is heuristic (RECALLS.md). Decide what to do for customers who bought a recalled item (refund,
    notice), and the recall section text on /product-safety.
13. **CPSIA / children's products** (toys, children's items): certificates (CPC), tracking labels and age grading are not
    checked by the code.

## Policy pages (templates)
14. /policies/shipping, /policies/returns, /policies/privacy, /policies/terms and /product-safety are marked
    "Draft wording: to be reviewed by counsel". Replace with approved text. Privacy needs state-law review (e.g. CCPA/CPRA)
    and a cookie decision.

## Tax
15. See TAX_INTEGRATION.md: tax engine, home-state registration, nexus monitoring, tax codes per department, resale
    certificates. No tax codes are filled in.

## Data and operations
16. Who reviews the compliance queue, how often, and the audit-log retention period.
17. openFDA terms of service and the CPSC data terms: confirm the intended use is fine (public data, read-only).
