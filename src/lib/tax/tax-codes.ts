// Product tax codes. Checkout tax (rates, nexus, collection) is owned by the returns/checkout worker; this module only
// owns the PRODUCT side: a nullable Product.taxCode in Stripe's "txcd_########" format. No code is invented here:
// a null code means "use the Stripe account default", and department defaults stay empty until the owner's tax adviser
// chooses them (see docs/compliance/TAX_INTEGRATION.md). Stripe's code list was not re-verified in this session.
export const TAX_CODE_PATTERN = /^txcd_\d{8}$/;

export function isValidTaxCode(code: string | null | undefined): boolean {
  return !!code && TAX_CODE_PATTERN.test(code);
}

/** Department slug to tax code. Intentionally empty: filling it is an owner/tax-adviser decision. */
export const DEPARTMENT_TAX_CODES: Record<string, string | undefined> = {};

/** The code checkout should send for a product: its own, else its department's, else null (account default). */
export function taxCodeForProduct(p: { taxCode?: string | null; categorySlug?: string | null; parentSlug?: string | null }): string | null {
  if (isValidTaxCode(p.taxCode)) return p.taxCode!;
  for (const slug of [p.categorySlug, p.parentSlug]) {
    const c = slug ? DEPARTMENT_TAX_CODES[slug] : undefined;
    if (isValidTaxCode(c)) return c!;
  }
  return null;
}
