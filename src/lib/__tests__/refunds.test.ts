import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient, type OrderStatus } from "@prisma/client";
import Stripe from "stripe";
import { issueRefund, RefundError, type RefundGateway } from "../payments/refunds";

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });

beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "OrderEvent","Refund","SupplierOrder","OrderItem","Order" RESTART IDENTITY CASCADE`);
});

async function order(status: OrderStatus, opts: { totalCents?: number; pi?: string | null; number?: string } = {}) {
  return db.order.create({
    data: {
      number: opts.number ?? `SM-RF-${Math.random().toString(36).slice(2, 8)}`,
      email: "rf@example.com", status, subtotalCents: 5000, totalCents: opts.totalCents ?? 5000,
      stripePaymentIntent: opts.pi === undefined ? "pi_test_1" : opts.pi, shippingAddress: {},
    },
  });
}

/** Fake Stripe refunds API. Records every call; fails on demand. Never touches the network. */
function fakeStripe(failWith?: string) {
  const calls: { params: Stripe.RefundCreateParams; options?: Stripe.RequestOptions }[] = [];
  const gateway: RefundGateway = {
    refunds: {
      create: vi.fn(async (params: Stripe.RefundCreateParams, options?: Stripe.RequestOptions) => {
        calls.push({ params, options });
        if (failWith) throw new Error(failWith);
        return { id: `re_fake_${calls.length}`, status: "succeeded" };
      }),
    },
  };
  return { calls, gateway };
}

const base = (o: { id: string }, extra: Partial<Parameters<typeof issueRefund>[1]> = {}) => ({
  orderId: o.id, amountCents: 1000, reason: "damaged", mode: "test" as const, gateway: () => { throw new Error("not expected"); }, ...extra,
});

describe("refunds: partial and full, with the paid total as the limit", () => {
  it("a partial refund records a Refund row, updates refundedCents, and calls Stripe with the payment intent", async () => {
    const o = await order("SHIPPED");
    const f = fakeStripe();
    const r = await issueRefund(db, base(o, { gateway: () => f.gateway }));

    expect(r).toMatchObject({ orderStatus: "PARTIALLY_REFUNDED", refundedCents: 1000, remainingCents: 4000, stripeRefundId: "re_fake_1" });
    const after = await db.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(after).toMatchObject({ status: "PARTIALLY_REFUNDED", refundedCents: 1000 });
    const row = await db.refund.findUniqueOrThrow({ where: { id: r.refundId } });
    expect(row).toMatchObject({ status: "SUCCEEDED", amountCents: 1000, stripeRefundId: "re_fake_1", reason: "damaged" });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].params).toMatchObject({ payment_intent: "pi_test_1", amount: 1000 });
    expect(f.calls[0].options).toEqual({ idempotencyKey: `refund_${r.refundId}` });
  });

  it("a second refund that takes the total to the paid amount moves the order to REFUNDED", async () => {
    const o = await order("DELIVERED");
    const f = fakeStripe();
    await issueRefund(db, base(o, { amountCents: 1000, gateway: () => f.gateway }));
    const last = await issueRefund(db, base(o, { amountCents: 4000, gateway: () => f.gateway }));
    expect(last).toMatchObject({ orderStatus: "REFUNDED", refundedCents: 5000, remainingCents: 0 });
    expect(f.calls).toHaveLength(2);
  });

  it("refuses a refund that would exceed the paid total, with nothing written and no Stripe call", async () => {
    const o = await order("SHIPPED");
    const f = fakeStripe();
    await issueRefund(db, base(o, { amountCents: 4000, gateway: () => f.gateway }));
    await expect(issueRefund(db, base(o, { amountCents: 1001, gateway: () => f.gateway }))).rejects.toThrow("would exceed the paid total");
    expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).refundedCents).toBe(4000);
    expect(await db.refund.count({ where: { orderId: o.id } })).toBe(1);
    expect(f.calls).toHaveLength(1);
  });

  it("refuses zero, negative, fractional and missing amounts", async () => {
    const o = await order("SHIPPED");
    const f = fakeStripe();
    for (const amountCents of [0, -5, 1.5, Number.NaN]) {
      await expect(issueRefund(db, base(o, { amountCents, gateway: () => f.gateway }))).rejects.toBeInstanceOf(RefundError);
    }
    expect(f.calls).toHaveLength(0);
  });

  it("two concurrent refunds cannot take the order past its paid total", async () => {
    const o = await order("SHIPPED");
    const f = fakeStripe();
    const results = await Promise.allSettled([
      issueRefund(db, base(o, { amountCents: 3000, gateway: () => f.gateway })),
      issueRefund(db, base(o, { amountCents: 3000, gateway: () => f.gateway })),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).refundedCents).toBe(3000);
    expect(f.calls).toHaveLength(1);
  });
});

describe("refunds: when a refund must not reach Stripe", () => {
  it("allows a live refund once the owner has authorised live payments", async () => {
    const o = await order("SHIPPED");
    const f = fakeStripe();
    process.env.ALLOW_LIVE_STRIPE = "true";
    try {
      const r = await issueRefund(db, base(o, { mode: "live", gateway: () => f.gateway }));
      expect(r.refundedCents).toBeGreaterThan(0);
    } finally { delete process.env.ALLOW_LIVE_STRIPE; }
  });

  it("refuses in live mode and never builds the live client", async () => {
    const o = await order("SHIPPED");
    const factory = vi.fn(() => fakeStripe().gateway);
    await expect(issueRefund(db, base(o, { mode: "live", gateway: factory }))).rejects.toThrow("only enabled in Stripe test mode");
    expect(factory).not.toHaveBeenCalled();
    expect(await db.refund.count()).toBe(0);
  });

  it("refuses an order with no payment intent", async () => {
    const o = await order("SHIPPED", { pi: null });
    const factory = vi.fn(() => fakeStripe().gateway);
    await expect(issueRefund(db, base(o, { gateway: factory }))).rejects.toThrow("no Stripe payment intent");
    expect(factory).not.toHaveBeenCalled();
  });

  it("refuses an order that has not shipped", async () => {
    const o = await order("PAID");
    const factory = vi.fn(() => fakeStripe().gateway);
    await expect(issueRefund(db, base(o, { gateway: factory }))).rejects.toThrow("refunds need a shipped order");
    expect(factory).not.toHaveBeenCalled();
    expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("PAID");
  });
});

describe("refunds: Stripe refusal leaves no partial state", () => {
  it("releases the reservation, marks the Refund FAILED and keeps the order's status", async () => {
    const o = await order("SHIPPED");
    const f = fakeStripe("card network refused the refund");
    await expect(issueRefund(db, base(o, { gateway: () => f.gateway }))).rejects.toThrow("Stripe did not accept the refund");

    const after = await db.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(after).toMatchObject({ status: "SHIPPED", refundedCents: 0 });
    const row = await db.refund.findFirstOrThrow({ where: { orderId: o.id } });
    expect(row).toMatchObject({ status: "FAILED", error: "card network refused the refund", stripeRefundId: null });
    expect(await db.orderEvent.count({ where: { orderId: o.id, type: "REFUND_FAILED" } })).toBe(1);
  });

  it("after a refusal, a later refund for the same amount can still succeed", async () => {
    const o = await order("SHIPPED");
    await expect(issueRefund(db, base(o, { gateway: () => fakeStripe("nope").gateway }))).rejects.toBeInstanceOf(RefundError);
    const ok = fakeStripe();
    const r = await issueRefund(db, base(o, { gateway: () => ok.gateway }));
    expect(r.refundedCents).toBe(1000);
  });
});
