import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient, type OrderStatus } from "@prisma/client";
import { rankByTrend, refreshTrendScores, scoreSales, TREND_HALF_LIFE_DAYS, TREND_WINDOW_DAYS } from "../storefront/trending";
import { queryProducts } from "../storefront/search";

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "OrderItem","OrderEvent","Order","Variant","Product","Category","Customer","AuditLog" RESTART IDENTITY CASCADE`);
});

const NOW = new Date("2026-12-07T12:00:00Z");
const DAY = 86_400_000;

describe("trend scoring (pure)", () => {
  it("ranks a recent sale above an older sale of more units", () => {
    const scores = scoreSales(
      [
        { productId: "old", quantity: 10, paidAt: new Date(NOW.getTime() - 10 * DAY) },
        { productId: "new", quantity: 2, paidAt: new Date(NOW.getTime() - 1 * DAY) },
      ],
      NOW,
    );
    expect(rankByTrend(scores)).toEqual(["new", "old"]);
  });

  it("halves a unit's weight every half-life", () => {
    const scores = scoreSales([{ productId: "x", quantity: 2, paidAt: new Date(NOW.getTime() - TREND_HALF_LIFE_DAYS * DAY) }], NOW);
    expect(scores.get("x")).toBeCloseTo(1, 10);
  });

  it("ignores sales older than the window", () => {
    const scores = scoreSales([{ productId: "stale", quantity: 50, paidAt: new Date(NOW.getTime() - (TREND_WINDOW_DAYS + 1) * DAY) }], NOW);
    expect(scores.has("stale")).toBe(false);
  });

  it("orders equal scores by product id so the result is stable", () => {
    const scores = new Map([["b", 2], ["a", 2], ["c", 3]]);
    expect(rankByTrend(scores)).toEqual(["c", "a", "b"]);
  });
});

describe("trend refresh from paid orders (database)", () => {
  async function product(slug: string) {
    const p = await db.product.create({ data: { slug, title: slug, dedupeKey: slug, published: true, imageUrls: [] } });
    const v = await db.variant.create({ data: { productId: p.id, sku: `SKU-${slug}`, optionLabel: "Std", priceCents: 1000, available: true } });
    return { productId: p.id, variantId: v.id };
  }

  async function sale(productId: string, variantId: string, quantity: number, paidAt: Date, status: OrderStatus = "PAID") {
    await db.order.create({
      data: {
        number: `SM-${Math.random().toString(36).slice(2, 10).toUpperCase()}`,
        email: "buyer@example.com",
        status,
        createdAt: paidAt,
        subtotalCents: 1000 * quantity,
        totalCents: 1000 * quantity,
        shippingAddress: {},
        items: { create: [{ productId, variantId, quantity, unitPriceCents: 1000 }] },
      },
    });
  }

  it("orders products by recent paid units and excludes unpaid and out-of-window sales", async () => {
    const a = await product("alpha");
    const b = await product("bravo");
    const c = await product("charlie");
    const d = await product("delta");
    await sale(a.productId, a.variantId, 5, new Date(NOW.getTime() - 1 * DAY));           // recent, paid
    await sale(c.productId, c.variantId, 3, NOW);                                          // today, paid
    await sale(b.productId, b.variantId, 10, new Date(NOW.getTime() - 20 * DAY));          // outside the window
    await sale(d.productId, d.variantId, 4, NOW, "PENDING_PAYMENT");                       // never paid
    await sale(d.productId, d.variantId, 4, NOW, "SUBMITTED_TO_SUPPLIER");                 // still paid, so it counts

    const r = await refreshTrendScores(db, NOW);
    expect(r.scored).toBe(3);

    const score = async (productId: string) => (await db.product.findUniqueOrThrow({ where: { id: productId } })).trendScore;
    // alpha: 5 units, one day old -> 5 * 0.5^(1/3) ~ 3.97. charlie: 3 units today -> 3.
    // delta: 4 units today in a SUBMITTED_TO_SUPPLIER order (paid, so counted) -> 4. Its PENDING order is ignored.
    // bravo: its only sale is outside the window -> 0.
    expect(await score(a.productId)).toBeCloseTo(5 * Math.pow(0.5, 1 / 3), 2);
    expect(await score(c.productId)).toBeCloseTo(3, 2);
    expect(await score(d.productId)).toBeCloseTo(4, 2);
    expect(await score(b.productId)).toBe(0);

    const order = await queryProducts({ sort: "trending", pageSize: 10 });
    expect(order.items.map((i) => i.slug)).toEqual(["delta", "alpha", "charlie", "bravo"]);
  });

  it("resets a product's score to zero once its sales leave the window", async () => {
    const a = await product("fading");
    await sale(a.productId, a.variantId, 2, new Date(NOW.getTime() - 2 * DAY));
    await refreshTrendScores(db, NOW);
    expect((await db.product.findUniqueOrThrow({ where: { id: a.productId } })).trendScore).toBeGreaterThan(0);

    const later = new Date(NOW.getTime() + (TREND_WINDOW_DAYS + 5) * DAY);
    const r = await refreshTrendScores(db, later);
    expect(r).toEqual({ scored: 0, cleared: 1 });
    expect((await db.product.findUniqueOrThrow({ where: { id: a.productId } })).trendScore).toBe(0);
  });
});
