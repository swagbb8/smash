import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { MAX_SAVED, savedSlugs, toggleSavedBySlug } from "../storefront/saved";

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "WishlistItem","SupplierVariant","SupplierListing","Variant","Product","Supplier" RESTART IDENTITY CASCADE`);
});

async function product(slug: string, published = true) {
  const s = await db.supplier.upsert({ where: { code: "cj" }, update: {}, create: { code: "cj", name: "CJ", kind: "API", connectionStatus: "CONNECTED", enabled: true } });
  const p = await db.product.create({ data: { slug, title: slug, dedupeKey: slug, published } });
  const v = await db.variant.create({ data: { productId: p.id, sku: `S-${slug}`, optionLabel: "Default", priceCents: 1500, available: true } });
  const l = await db.supplierListing.create({ data: { productId: p.id, supplierId: s.id, externalId: `E-${slug}`, status: "PUBLISHED" } });
  await db.supplierVariant.create({ data: { listingId: l.id, variantId: v.id, externalVariantId: `X-${slug}`, costCents: 500, stock: 5 } });
  return p;
}

describe("saved items", () => {
  it("toggles by slug and lists newest first", async () => {
    await product("mug"); await product("lamp");
    expect(await toggleSavedBySlug(db, "v1", "mug")).toEqual({ status: "saved", count: 1 });
    expect(await toggleSavedBySlug(db, "v1", "lamp")).toEqual({ status: "saved", count: 2 });
    expect(await savedSlugs(db, "v1")).toEqual(["lamp", "mug"]);
    expect(await toggleSavedBySlug(db, "v1", "mug")).toEqual({ status: "removed", count: 1 });
    expect(await savedSlugs(db, "v1")).toEqual(["lamp"]);
    expect(await savedSlugs(db, "someone-else")).toEqual([]);
    expect(await savedSlugs(db, null)).toEqual([]);
  });

  it("refuses unknown or hidden products and hides ones that stop selling", async () => {
    await product("hidden", false);
    expect(await toggleSavedBySlug(db, "v1", "hidden")).toEqual({ status: "missing" });
    expect(await toggleSavedBySlug(db, "v1", "nope")).toEqual({ status: "missing" });
    const p = await product("gone-later");
    await toggleSavedBySlug(db, "v1", "gone-later");
    await db.product.update({ where: { id: p.id }, data: { published: false } });
    expect(await savedSlugs(db, "v1")).toEqual([]);
  });

  it("caps the list size", async () => {
    await product("one-more");
    await db.product.createMany({ data: Array.from({ length: MAX_SAVED }, (_, i) => ({ slug: `bulk-${i}`, title: `Bulk ${i}`, dedupeKey: `bulk-${i}`, published: true })) });
    const bulk = await db.product.findMany({ where: { slug: { startsWith: "bulk-" } }, select: { id: true } });
    await db.wishlistItem.createMany({ data: bulk.map((b) => ({ visitorId: "v1", productId: b.id })) });
    expect(await toggleSavedBySlug(db, "v1", "one-more")).toEqual({ status: "full", count: MAX_SAVED });
    expect(await toggleSavedBySlug(db, "v2", "one-more")).toEqual({ status: "saved", count: 1 });
  });
});
