import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import type Stripe from "stripe";
import { handleDispute, hasOpenDispute } from "../payments/disputes";

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "OrderEvent","SupplierOrder","OrderItem","Order","AutomationAlert" RESTART IDENTITY CASCADE`);
});

const order = (status: string, pi = "pi_disputed") => db.order.create({ data: { number: `SM-D-${Math.random().toString(36).slice(2, 8)}`, email: "c@example.com", status, subtotalCents: 2000, taxCents: 0, totalCents: 2500, shippingAddress: {}, stripePaymentIntent: pi } as never });
const dispute = (o: Partial<Stripe.Dispute> = {}) => ({ id: "dp_1", amount: 2500, reason: "fraudulent", status: "needs_response", payment_intent: "pi_disputed", charge: "ch_1", evidence_details: { due_by: Date.UTC(2027, 0, 5) / 1000 }, ...o }) as unknown as Stripe.Dispute;

describe("chargebacks", () => {
  it("holds an order not yet sent to a supplier, alerts the owner with the deadline, and blocks supplier spending", async () => {
    const o = await order("PAID");
    const r = await handleDispute(db, "charge.dispute.created", dispute());
    expect(r.detail).toBe("order held");
    expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("ON_HOLD");
    expect(await hasOpenDispute(db, o.id)).toBe(true);
    const alert = await db.automationAlert.findFirstOrThrow({ where: { dedupeKey: "dispute:dp_1" } });
    expect(alert.severity).toBe("needs_attention");
    expect(alert.message).toMatch(/Respond in Stripe/);
  });

  it("releases the order when the dispute is won, and only then", async () => {
    const o = await order("PAID");
    await handleDispute(db, "charge.dispute.created", dispute());
    await handleDispute(db, "charge.dispute.closed", dispute({ status: "won" }));
    expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("PAID");
    expect(await hasOpenDispute(db, o.id)).toBe(false);
    expect(await db.automationAlert.count({ where: { dedupeKey: "dispute:dp_1", resolvedAt: null } })).toBe(0);
  });

  it("keeps a lost dispute's order on hold and tells the owner to cancel it", async () => {
    const o = await order("PAID");
    await handleDispute(db, "charge.dispute.created", dispute());
    await handleDispute(db, "charge.dispute.closed", dispute({ status: "lost" }));
    expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("ON_HOLD");
    expect((await db.automationAlert.findFirstOrThrow({ where: { dedupeKey: "dispute-lost:dp_1" } })).message).toMatch(/cancel the order/);
  });

  it("does not change an order that already shipped, but still alerts", async () => {
    const o = await order("SHIPPED");
    await handleDispute(db, "charge.dispute.created", dispute());
    expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("SHIPPED");
    expect(await db.automationAlert.count({ where: { dedupeKey: "dispute:dp_1" } })).toBe(1);
  });

  it("fulfilment skips an order while its chargeback is open", async () => {
    const { submitOrderToSuppliers } = await import("../automation/fulfillment");
    const o = await order("PAID");
    await handleDispute(db, "charge.dispute.created", dispute());
    const r = await submitOrderToSuppliers(db, o.id, new Map(), { supplierOrdersEnabled: true, liveCheckoutEnabled: false, emergencyShutdown: false, dailySupplierSpendCapCents: 10_000, perOrderSupplierCapCents: 6_000 } as never);
    expect(r[0]).toMatchObject({ outcome: "SKIPPED", reason: "chargeback open on this order" });
  });

  it("alerts even when no order matches the charge", async () => {
    await handleDispute(db, "charge.dispute.created", dispute({ payment_intent: "pi_unknown" } as never));
    expect((await db.automationAlert.findFirstOrThrow({ where: { dedupeKey: "dispute:dp_1" } })).subject).toMatch(/charge ch_1/);
  });
});
