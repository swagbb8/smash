import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { RECENT_LIMIT, parseRecent, pushRecent, serializeRecent, isProductSlug } from "../storefront/recent";
import { customersAlsoViewed } from "../storefront/recommendations";

describe("recently viewed cookie (pure)", () => {
  it("caps the list at 12 entries", () => {
    let list: string[] = [];
    for (let i = 0; i < 20; i++) list = pushRecent(list, `product-${i}`);
    expect(list).toHaveLength(RECENT_LIMIT);
    expect(list[0]).toBe("product-19");
    expect(list[11]).toBe("product-8");
  });

  it("never holds a duplicate: a repeat view moves the product to the front", () => {
    let list: string[] = [];
    for (const s of ["a", "b", "c", "a", "b", "a"]) list = pushRecent(list, s);
    expect(list).toEqual(["a", "b", "c"]);
  });

  it("drops duplicates and invalid entries from a tampered cookie", () => {
    expect(parseRecent("a,b,a,<script>,,c,DROP TABLE,d")).toEqual(["a", "b", "c", "d"]);
    expect(parseRecent("x,".repeat(40).slice(0, -1))).toEqual(["x"]);
    expect(parseRecent(undefined)).toEqual([]);
  });

  it("caps a long tampered cookie at 12 unique slugs", () => {
    const raw = Array.from({ length: 30 }, (_, i) => `s${i}`).join(",");
    expect(parseRecent(raw)).toHaveLength(RECENT_LIMIT);
  });

  it("refuses to record a non-slug value", () => {
    expect(pushRecent(["a"], "not a slug!")).toEqual(["a"]);
    expect(isProductSlug("valid-slug-123")).toBe(true);
    expect(isProductSlug("Upper")).toBe(false);
  });

  it("round-trips through the cookie format", () => {
    const list = ["one-abc12", "two-def34"];
    expect(parseRecent(serializeRecent(list))).toEqual(list);
  });
});

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "OrderItem","OrderEvent","Order","Variant","Product","Category","Customer","AuditLog" RESTART IDENTITY CASCADE`);
});

describe("customers also viewed (database)", () => {
  async function product(slug: string, categoryId: string | null) {
    const p = await db.product.create({ data: { slug, title: slug, dedupeKey: slug, published: true, imageUrls: [], categoryId } });
    const v = await db.variant.create({ data: { productId: p.id, sku: `SKU-${slug}`, optionLabel: "Std", priceCents: 1200, available: true } });
    return { id: p.id, variantId: v.id, slug };
  }

  it("shows recent views first, then same-category bestsellers, and never the current product", async () => {
    const cat = await db.category.create({ data: { slug: "tools", name: "Tools" } });
    const other = await db.category.create({ data: { slug: "toys", name: "Toys" } });
    const current = await product("current", cat.id);
    const viewed = await product("viewed", other.id);
    const top = await product("top-seller", cat.id);
    const second = await product("second-seller", cat.id);
    await product("other-cat-seller", other.id);
    const buyer = await db.customer.create({ data: { email: "buyer@example.com" } });
    const paid = (qty: number, productId: string, variantId: string) => db.order.create({
      data: {
        number: `SM-${productId.slice(-6)}-${qty}`, email: buyer.email, customerId: buyer.id, status: "PAID",
        subtotalCents: 1200 * qty, totalCents: 1200 * qty, shippingAddress: {},
        items: { create: [{ productId, variantId, quantity: qty, unitPriceCents: 1200 }] },
      },
    });
    const o1 = await product("other-cat-seller-2", other.id);
    await paid(9, top.id, top.variantId);
    await paid(4, second.id, second.variantId);
    await paid(20, o1.id, o1.variantId);

    const recs = await customersAlsoViewed(db, {
      productId: current.id, slug: current.slug, categoryId: cat.id, recentSlugs: ["current", "viewed"], limit: 4,
    });
    expect(recs.map((r) => [r.card.slug, r.source])).toEqual([
      ["viewed", "recent"],
      ["top-seller", "bestseller"],
      ["second-seller", "bestseller"],
    ]);
  });

  it("with no history, falls back to bestsellers in the same category only", async () => {
    const cat = await db.category.create({ data: { slug: "kit", name: "Kitchen" } });
    const current = await product("cur-k", cat.id);
    const seller = await product("seller-k", cat.id);
    const buyer = await db.customer.create({ data: { email: "k@example.com" } });
    await db.order.create({
      data: {
        number: "SM-K-1", email: buyer.email, customerId: buyer.id, status: "PAID", subtotalCents: 1200, totalCents: 1200, shippingAddress: {},
        items: { create: [{ productId: seller.id, variantId: seller.variantId, quantity: 1, unitPriceCents: 1200 }] },
      },
    });
    const recs = await customersAlsoViewed(db, { productId: current.id, slug: current.slug, categoryId: cat.id, recentSlugs: [], limit: 4 });
    expect(recs.map((r) => r.card.slug)).toEqual(["seller-k"]);
    expect(recs[0].source).toBe("bestseller");
  });
});
