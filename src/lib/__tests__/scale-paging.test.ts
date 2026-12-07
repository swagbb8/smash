// Scale fixes: trigger-maintained Product.minPriceCents and back-half (reverse) paging must not change results.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { queryProducts, type SortKey } from "../storefront/search";

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "OrderItem","Order","CartItem","Review","WishlistItem","Variant","Product","Category" RESTART IDENTITY CASCADE`);
});

describe("Product.minPriceCents trigger", () => {
  it("tracks the lowest variant price through insert, update, move and delete", async () => {
    const a = await db.product.create({ data: { slug: "a", title: "A", dedupeKey: "a", published: true } });
    const b = await db.product.create({ data: { slug: "b", title: "B", dedupeKey: "b", published: true } });
    const min = async (id: string) => (await db.product.findUniqueOrThrow({ where: { id } })).minPriceCents;
    expect(await min(a.id)).toBeNull();
    await db.variant.createMany({ data: [{ productId: a.id, sku: "a1", optionLabel: "1", priceCents: 900 }, { productId: a.id, sku: "a2", optionLabel: "2", priceCents: 700 }] });
    expect(await min(a.id)).toBe(700);
    await db.variant.update({ where: { sku: "a2" }, data: { priceCents: 1200 } });
    expect(await min(a.id)).toBe(900);
    await db.variant.update({ where: { sku: "a1" }, data: { productId: b.id } });
    expect([await min(a.id), await min(b.id)]).toEqual([1200, 900]);
    await db.variant.deleteMany({ where: { productId: a.id } });
    expect(await min(a.id)).toBeNull();
  });
});

describe("back-half paging", () => {
  it("every page of every sort matches the same rows read in one forward page, including ties and products without variants", async () => {
    for (let i = 0; i < 37; i++) {
      const p = await db.product.create({ data: { slug: `p${i}`, title: `Ceramic mug ${i}`, dedupeKey: `k${i}`, published: true, trendScore: i % 4, discountPercent: i % 3, createdAt: new Date(Date.UTC(2026, 0, 1 + (i % 5))) } });
      if (i % 9 !== 0) await db.variant.create({ data: { productId: p.id, sku: `s${i}`, optionLabel: "x", priceCents: 1000 + (i % 6) * 100 } });
    }
    const sorts: (SortKey | undefined)[] = [undefined, "trending", "price-asc", "price-desc", "newest", "discount"];
    for (const q of [undefined, "mug"]) {
      for (const sort of sorts) {
        const all = await queryProducts({ q, sort, pageSize: 48 });
        expect(all.total).toBe(37);
        const pages: string[] = [];
        for (let page = 1; page <= Math.ceil(37 / 5); page++) pages.push(...(await queryProducts({ q, sort, page, pageSize: 5 })).items.map((x) => x.slug));
        expect(pages, `sort=${sort} q=${q}`).toEqual(all.items.map((x) => x.slug));
      }
    }
    const asc = (await queryProducts({ sort: "price-asc", pageSize: 48 })).items;
    expect(asc.slice(-5).every((x) => x.priceCents === 0)).toBe(true); // no variants: last (NULLS LAST)
  });
});
