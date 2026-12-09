import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { deckPage, deckSource, DECK_MAX_PAGE, nextDeckPage, parseDeckMode } from "../storefront/deck";
import { FEED_MAX_PAGES } from "../storefront/home-feed";

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "WishlistItem","CartItem","SupplierVariant","SupplierListing","Variant","Product","Category","Supplier" RESTART IDENTITY CASCADE`);
});

async function product(slug: string, options: number, extra: { categoryId?: string; priceCents?: number } = {}) {
  const s = await db.supplier.upsert({ where: { code: "cj" }, update: {}, create: { code: "cj", name: "CJ", kind: "API", connectionStatus: "CONNECTED", enabled: true } });
  const p = await db.product.create({ data: { slug, title: slug, dedupeKey: slug, published: true, imageUrls: ["https://example.com/a.jpg"], categoryId: extra.categoryId } });
  const l = await db.supplierListing.create({ data: { productId: p.id, supplierId: s.id, externalId: `E-${slug}`, status: "PUBLISHED" } });
  for (let i = 0; i < options; i++) {
    const v = await db.variant.create({ data: { productId: p.id, sku: `S-${slug}-${i}`, optionLabel: `Opt ${i}`, priceCents: (extra.priceCents ?? 1500) + i, available: true } });
    await db.supplierVariant.create({ data: { listingId: l.id, variantId: v.id, externalVariantId: `X-${slug}-${i}`, costCents: 500, stock: 5 } });
  }
}

describe("smash deck", () => {
  it("deals For you, then Popular, then New", () => {
    expect(deckSource(1)).toEqual({ feed: "for-you", page: 1 });
    expect(deckSource(FEED_MAX_PAGES + 1)).toEqual({ feed: "popular", page: 1 });
    expect(deckSource(DECK_MAX_PAGE)).toEqual({ feed: "new", page: FEED_MAX_PAGES });
    expect(deckSource(0)).toBeNull();
    expect(deckSource(DECK_MAX_PAGE + 1)).toBeNull();
    expect(nextDeckPage(3, false)).toBe(4);
    expect(nextDeckPage(3, true)).toBe(FEED_MAX_PAGES + 1);
  });

  it("only offers quick add for products with a single option", async () => {
    await product("one-option", 1);
    await product("two-options", 2);
    const r = await deckPage(FEED_MAX_PAGES + 1, []); // Popular, page 1
    const bySlug = Object.fromEntries(r.items.map((c) => [c.slug, c.variantId]));
    expect(typeof bySlug["one-option"]).toBe("string");
    expect(bySlug["two-options"]).toBeNull();
    expect(r.next).toBe(2 * FEED_MAX_PAGES + 1); // Popular ran out, so New is next
  });

  it("reads deck modes safely", () => {
    const depts = ["pets", "toys"];
    expect(parseDeckMode("under-25", depts)).toBe("under-25");
    expect(parseDeckMode("deals", depts)).toBe("deals");
    expect(parseDeckMode("dept:pets", depts)).toBe("dept:pets");
    expect(parseDeckMode("dept:nope", depts)).toBe("for-you");
    expect(parseDeckMode(null, depts)).toBe("for-you");
  });

  it("deals one department or one price band", async () => {
    const pets = await db.category.create({ data: { slug: "pets", name: "Pets" } });
    const toys = await db.category.create({ data: { slug: "toys", name: "Toys" } });
    await product("leash", 1, { categoryId: pets.id, priceCents: 1800 });
    await product("bed", 1, { categoryId: pets.id, priceCents: 4500 });
    await product("blocks", 1, { categoryId: toys.id, priceCents: 900 });
    const dept = await deckPage(1, [], "dept:pets");
    expect(dept.items.map((c) => c.slug).sort()).toEqual(["bed", "leash"]);
    expect(dept.next).toBeNull();
    const cheap = await deckPage(1, [], "under-25");
    expect(cheap.items.map((c) => c.slug).sort()).toEqual(["blocks", "leash"]);
  });
});
