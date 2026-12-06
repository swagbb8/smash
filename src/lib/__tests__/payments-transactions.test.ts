import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import Stripe from "stripe";
import { markOrderPaid } from "../payments/orders";

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });

beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "OrderEvent","OrderItem","Order","Coupon" RESTART IDENTITY CASCADE`);
});

async function couponOrder(sessionId: string, code: string) {
  await db.coupon.create({ data: { code, type: "FIXED", value: 300, maxRedemptions: 1 } });
  return db.order.create({
    data: { number: `SM-TX-${sessionId}`, email: "tx@example.com", status: "PENDING_PAYMENT", subtotalCents: 2000, totalCents: 1699, couponCode: code, discountCents: 300, shippingAddress: {}, stripeSessionId: sessionId },
  });
}

function session(id: string) {
  return {
    id, payment_intent: "pi_tx_1",
    customer_details: { email: "buyer@example.com", name: "Pat", phone: null, address: { line1: "1 Main", city: "Wheaton", state: "IL", postal_code: "60187", country: "US" } },
  } as unknown as Stripe.Checkout.Session;
}

describe("payment writes are all-or-nothing", () => {
  it("a failure after the order, event and coupon writes rolls every one of them back", async () => {
    const order = await couponOrder("cs_tx_1", "ONCE1");
    await expect(markOrderPaid(db, session("cs_tx_1"), { afterWrites: async () => { throw new Error("disk full mid-payment"); } }))
      .rejects.toThrow("disk full mid-payment");

    const after = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.status).toBe("PENDING_PAYMENT");
    expect(after.stripePaymentIntent).toBeNull();
    expect(after.shippingAddress).toEqual({});
    expect(await db.orderEvent.count({ where: { orderId: order.id } })).toBe(0);
    expect((await db.coupon.findUniqueOrThrow({ where: { code: "ONCE1" } })).redemptions).toBe(0);
  });

  it("after such a failure, the same session can still be paid cleanly", async () => {
    const order = await couponOrder("cs_tx_2", "ONCE2");
    await expect(markOrderPaid(db, session("cs_tx_2"), { afterWrites: async () => { throw new Error("boom"); } })).rejects.toThrow("boom");
    const retry = await markOrderPaid(db, session("cs_tx_2"));
    expect(retry).toMatchObject({ orderId: order.id, changed: true });
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("PAID");
    expect(await db.orderEvent.count({ where: { orderId: order.id, type: "PAID" } })).toBe(1);
    expect((await db.coupon.findUniqueOrThrow({ where: { code: "ONCE2" } })).redemptions).toBe(1);
  });

  it("a payment arriving for an expired checkout is flagged for review, not silently revived", async () => {
    const order = await couponOrder("cs_tx_3", "LATE3");
    await db.order.update({ where: { id: order.id }, data: { status: "FAILED" } });
    const r = await markOrderPaid(db, session("cs_tx_3"));
    expect(r).toMatchObject({ changed: false });
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("FAILED");
    expect(await db.orderEvent.count({ where: { orderId: order.id, type: "ATTENTION" } })).toBe(1);
    expect((await db.coupon.findUniqueOrThrow({ where: { code: "LATE3" } })).redemptions).toBe(0);
  });

  it("two different payment deliveries for one session take the last use of a coupon only once", async () => {
    const order = await couponOrder("cs_tx_4", "RACE4");
    const results = await Promise.all([markOrderPaid(db, session("cs_tx_4")), markOrderPaid(db, session("cs_tx_4"))]);
    expect(results.filter((r) => r?.changed)).toHaveLength(1);
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("PAID");
    expect((await db.coupon.findUniqueOrThrow({ where: { code: "RACE4" } })).redemptions).toBe(1);
    expect(await db.orderEvent.count({ where: { orderId: order.id, type: "NOTE" } })).toBe(0);
  });
});
