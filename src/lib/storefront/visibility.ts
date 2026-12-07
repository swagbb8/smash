import { Prisma } from "@prisma/client";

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
  // complianceStatus: held, blocked and quarantined products are never sellable, whatever their published flag says.
  const base: Prisma.ProductWhereInput = { published: true, complianceStatus: "CLEARED" };
  if (!isProductionStore()) return base;
  return {
    ...base,
    // The sandbox supplier is recognised by kind or by its code: rows created by the importer carry kind API.
    listings: { some: { status: "PUBLISHED", supplier: { kind: { not: "MOCK" }, code: { not: "mock" } } } },
  };
}

/** Same rule expressed for a variant, for cart and checkout lookups. */
export function sellableVariantWhere(): Prisma.VariantWhereInput {
  return { available: true, product: sellableProductWhere() };
}

/**
 * The same rule as sellableProductWhere(), as SQL for raw paging queries (full-text search).
 * It must mirror that function: storefront.test.ts checks both forms return the same products in each store mode.
 * `alias` is the Product table alias in the enclosing query; it is an internal constant, never user input.
 */
export function sellableProductSql(alias: "p" = "p"): Prisma.Sql {
  const a = Prisma.raw(`"${alias}"`);
  const cleared = Prisma.sql`${a}."published" = true AND ${a}."complianceStatus" = 'CLEARED'`;
  if (!isProductionStore()) return cleared;
  return Prisma.sql`${cleared} AND EXISTS (
    SELECT 1 FROM "SupplierListing" sl
    JOIN "Supplier" ss ON ss."id" = sl."supplierId"
    WHERE sl."productId" = ${a}."id" AND sl."status" = 'PUBLISHED' AND ss."kind" <> 'MOCK' AND ss."code" <> 'mock'
  )`;
}
