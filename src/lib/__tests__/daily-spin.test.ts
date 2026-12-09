import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { pickPrize, spinToday, SPIN_MAX_PER_NETWORK_PER_DAY, todaysSpin } from "../promotions/spin";
import { prepareCheckout } from "../payments/checkout";
import { getPricingPolicy } from "../commerce/policy";
import { minimumProfitRetailCents } from "../commerce/pricing";

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "SpinResult","Coupon","SupplierVariant","SupplierListing","Variant","Product","Supplier" RESTART IDENTITY CASCADE`);
});

const fixed = (seq: number[]) => { let i = 0; return (n: number) => (seq[i++ % seq.length]) % n; };

describe("daily spin", () => {
  it("uses the published odds", () => {
    expect([0, 59, 60, 89, 90, 99].map(pickPrize)).toEqual([5, 5, 10, 10, 15, 15]);
  });

  it("wins a real single-use, profit-guarded code once per visitor per day", async () => {
    const now = new Date("2026-12-09T15:00:00Z");
    const r = await spinToday(db, "visitor-1", "1.2.3.4", { now, rand: fixed([95, 1, 2, 3, 4, 5, 6, 7]) });
    expect(r).toMatchObject({ status: "won", percent: 15 });
    if (r.status === "limited") throw new Error("unexpected");
    const coupon = await db.coupon.findUniqueOrThrow({ where: { code: r.code } });
    expect(coupon).toMatchObject({ type: "PERCENT", value: 15, maxRedemptions: 1, profitGuard: true, minSubtotalCents: 2000 });
    expect(coupon.expiresAt!.getTime() - now.getTime()).toBe(48 * 3600_000);
    // Spinning again today gives the same result, not a second code.
    const again = await spinToday(db, "visitor-1", "1.2.3.4", { now, rand: fixed([0]) });
    expect(again).toMatchObject({ status: "already", percent: 15, code: r.code });
    expect(await db.coupon.count()).toBe(1);
    expect(await todaysSpin(db, "visitor-1", now)).toMatchObject({ percent: 15, code: r.code, used: false });
    // Tomorrow is a new spin.
    const tomorrow = await spinToday(db, "visitor-1", "1.2.3.4", { now: new Date("2026-12-10T15:00:00Z"), rand: fixed([10, 1, 2, 3, 4, 5, 6, 7]) });
    expect(tomorrow).toMatchObject({ status: "won", percent: 5 });
  });

  it("limits spins from one network per day", async () => {
    const now = new Date("2026-12-09T15:00:00Z");
    for (let i = 0; i < SPIN_MAX_PER_NETWORK_PER_DAY; i++) {
      expect((await spinToday(db, `v${i}`, "9.9.9.9", { now })).status).toBe("won");
    }
    expect((await spinToday(db, "v-extra", "9.9.9.9", { now })).status).toBe("limited");
    expect((await spinToday(db, "v-extra", "8.8.8.8", { now })).status).toBe("won");
  });
});

describe("profit guard at checkout", () => {
  async function item(price: number, cost: number, ship: number) {
    const s = await db.supplier.upsert({ where: { code: "cj" }, update: {}, create: { code: "cj", name: "CJ", kind: "API", connectionStatus: "CONNECTED", enabled: true } });
    const p = await db.product.create({ data: { slug: `p-${price}-${cost}`, title: "Item", dedupeKey: `k-${price}-${cost}`, published: true } });
    const v = await db.variant.create({ data: { productId: p.id, sku: `S-${price}-${cost}`, optionLabel: "Default", priceCents: price, available: true } });
    const l = await db.supplierListing.create({ data: { productId: p.id, supplierId: s.id, externalId: `E-${price}-${cost}`, status: "PUBLISHED", shippingCents: ship } });
    await db.supplierVariant.create({ data: { listingId: l.id, variantId: v.id, externalVariantId: `X-${price}-${cost}`, costCents: cost, stock: 10 } });
    return v.id;
  }

  it("caps a spin discount so the item keeps the minimum profit, and refuses when there is no room", async () => {
    const policy = await getPricingPolicy(db);
    const cost = 1000, ship = 300;
    const floor = minimumProfitRetailCents(policy, policy.minProfitCents, cost, ship);
    const roomy = await item(floor + 300, cost, ship); // $3 of room above the floor
    await db.coupon.create({ data: { code: "SPIN-TEST15", type: "PERCENT", value: 15, profitGuard: true, maxRedemptions: 1 } });
    const q = await prepareCheckout(db, [{ variantId: roomy, quantity: 2 }], { couponCode: "SPIN-TEST15", estimate: true });
    const raw = Math.floor(((floor + 300) * 2 * 15) / 100);
    expect(q.discountCents).toBe(Math.min(raw, 600));

    const tight = await item(floor, cost + 1, ship); // priced at its floor: no room
    await expect(prepareCheckout(db, [{ variantId: tight, quantity: 1 }], { couponCode: "SPIN-TEST15", estimate: true })).rejects.toThrow(/can't be used/);
  });

  it("leaves owner coupons without the guard unchanged", async () => {
    const policy = await getPricingPolicy(db);
    const floor = minimumProfitRetailCents(policy, policy.minProfitCents, 1000, 300);
    const v = await item(floor, 1000, 300);
    await db.coupon.create({ data: { code: "OWNER10", type: "PERCENT", value: 10 } });
    const q = await prepareCheckout(db, [{ variantId: v, quantity: 1 }], { couponCode: "OWNER10", estimate: true });
    expect(q.discountCents).toBe(Math.floor((floor * 10) / 100));
  });
});
