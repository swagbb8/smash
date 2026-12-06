import type { Prisma } from "@prisma/client";

/** True when the storefront must hide sandbox (MOCK) products. Set STORE_MODE=production on the live host. */
export function isProductionStore(): boolean {
  return process.env.STORE_MODE === "production";
}

/**
 * Single source of truth for "can a customer see / buy this product".
 * Every storefront entry point (search, product page, cart, add-to-cart, checkout, recommendations)
 * must use this, never a bare `published` check.
 */
export function sellableProductWhere(): Prisma.ProductWhereInput {
  const base: Prisma.ProductWhereInput = { published: true };
  if (!isProductionStore()) return base;
  return {
    ...base,
    listings: { some: { status: "PUBLISHED", supplier: { kind: { not: "MOCK" } } } },
  };
}

/** Same rule expressed for a variant, for cart and checkout lookups. */
export function sellableVariantWhere(): Prisma.VariantWhereInput {
  return { available: true, product: sellableProductWhere() };
}
