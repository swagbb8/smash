import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { quoteCoupon, redeemCoupon } from "../promotions/service";
import { prepareCheckout } from "../payments/checkout";

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "Coupon","OrderItem","Order","Variant","Product","Category","Supplier" RESTART IDENTITY CASCADE`);
  await db.supplier.create({ data: { code: "feedx", name: "Live", kind: "FEED", connectionStatus: "CONNECTED", enabled: true } });
});

async function sellable(slug: string, cents: number) {
  const sup = await db.supplier.findUniqueOrThrow({ where: { code: "feedx" } });
  const p = await db.product.create({ data: { slug, title: slug, dedupeKey: slug, published: true, imageUrls: [] } });
  const v = await db.variant.create({ data: { productId: p.id, sku: `S-${slug}`, optionLabel: "Std", priceCents: cents, available: true } });
  await db.supplierListing.create({ data: { productId: p.id, supplierId: sup.id, externalId: slug, status: "PUBLISHED" } });
  return v;
}

describe("coupons persisted in the database", () => {
  it("applies a stored percent code to the database price and reduces the total", async () => {
    const v = await sellable("mug", 2000);
    await db.coupon.create({ data: { code: "SAVE10", type: "PERCENT", value: 10, active: true } });
    const p = await prepareCheckout(db, [{ variantId: v.id, quantity: 2 }], { couponCode: "save 10!" });
    expect(p.subtotalCents).toBe(4000);
    expect(p.discountCents).toBe(400);
    // Shipping is still charged: the free-shipping threshold uses the pre-discount subtotal (under $50 here).
    expect(p.totalCents).toBe(4000 - 400 + 599);
  });
  it("rejects unknown, inactive, expired and minimum-spend failures with a reason", async () => {
    const v = await sellable("cheap", 500);
    await db.coupon.create({ data: { code: "OFF", type: "FIXED", value: 100, active: false } });
    await db.coupon.create({ data: { code: "OLD", type: "FIXED", value: 100, expiresAt: new Date(Date.now() - 1000) } });
    await db.coupon.create({ data: { code: "BIG", type: "FIXED", value: 100, minSubtotalCents: 5000 } });
    const cart = { subtotalCents: 500, lines: [{ lineCents: 500 }], isFirstOrder: true };
    await expect(quoteCoupon(db, "NOPE", cart)).rejects.toBeTruthy();
    await expect(quoteCoupon(db, "OFF", cart)).rejects.toBeTruthy();
    await expect(quoteCoupon(db, "OLD", cart)).rejects.toBeTruthy();
    await expect(quoteCoupon(db, "BIG", cart)).rejects.toBeTruthy();
    await expect(prepareCheckout(db, [{ variantId: v.id, quantity: 1 }], { couponCode: "BIG" })).rejects.toBeTruthy();
  });
  it("never lets redemptions exceed the limit, even when redeemed concurrently", async () => {
    await db.coupon.create({ data: { code: "ONCE", type: "FIXED", value: 100, maxRedemptions: 1 } });
    const results = await Promise.all([redeemCoupon(db, "ONCE"), redeemCoupon(db, "ONCE"), redeemCoupon(db, "ONCE")]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await db.coupon.findUniqueOrThrow({ where: { code: "ONCE" } })).redemptions).toBe(1);
  });
  it("enforces first-order-only codes", async () => {
    await db.coupon.create({ data: { code: "WELCOME", type: "PERCENT", value: 15, firstOrderOnly: true } });
    const cart = { subtotalCents: 2000, lines: [{ lineCents: 2000 }], isFirstOrder: false };
    await expect(quoteCoupon(db, "WELCOME", cart)).rejects.toBeTruthy();
  });
});
