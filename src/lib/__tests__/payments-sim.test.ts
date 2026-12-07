// Simulated paid order, end to end. Stripe, the admin session and Next's redirect are replaced by fakes;
// the supplier is the in-memory sandbox. Nothing here reaches the network.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import Stripe from "stripe";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => {
  class RedirectSignal extends Error {
    constructor(public readonly url: string) { super("NEXT_REDIRECT"); }
  }
  const stripeCalls: { params: Record<string, unknown>; options: unknown }[] = [];
  const gateway = {
    refunds: {
      create: async (params: Record<string, unknown>, options: unknown) => {
        stripeCalls.push({ params, options });
        return { id: `re_sim_${stripeCalls.length}`, status: "succeeded" };
      },
    },
  };
  return { RedirectSignal, stripeCalls, gateway };
});

vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new h.RedirectSignal(url); }, notFound: () => { throw new Error("notFound"); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/admin/auth", () => ({
  requireAdmin: async () => undefined, checkPassword: () => false, setAdminCookie: async () => undefined, clearAdminCookie: async () => undefined,
}));
vi.mock("@/lib/payments/stripe", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/payments/stripe")>();
  return { ...real, getStripe: () => h.gateway };
});

import { importFromSupplier } from "../automation/import";
import { submitOrderToSuppliers, retryDueSupplierOrders, syncTracking, SUPPLIER_RETRY_BASE_MS } from "../automation/fulfillment";
import { MockSupplier } from "../supplier/mock/adapter";
import { mockCatalog } from "../supplier/mock/catalog";
import { addToCart, getCartLines } from "../storefront/cart";
import { prepareCheckout, assertCheckoutAllowed } from "../payments/checkout";
import { createPendingOrder, markOrderPaid } from "../payments/orders";
import { handleStripeEvent } from "../payments/stripe-events";
import { refundAction } from "@/app/admin/actions";
import { TrackedOrderView } from "@/app/track/TrackedOrderView";
import { lookupOrder } from "@/lib/track/lookup";
import type { SupplierAdapter } from "../supplier/types";
import type { ControlState } from "../commerce/controls";

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
const EMAIL = "sim.buyer@example.com";
const controls: ControlState = {
  liveCheckoutEnabled: false, supplierOrdersEnabled: true, emergencyShutdown: false,
  dailySupplierSpendCapCents: 10_000_000, perOrderSupplierCapCents: 1_000_000,
};
const savedKey = process.env.STRIPE_SECRET_KEY;
const transcript: string[] = [];
const say = (line: string) => transcript.push(line);

beforeAll(async () => {
  await db.$connect();
  process.env.STRIPE_SECRET_KEY = "sk_test_sim_placeholder_not_real";
  delete process.env.STORE_MODE;
});
afterAll(async () => {
  process.env.STRIPE_SECRET_KEY = savedKey;
  process.stdout.write(`\n--- payments simulation transcript ---\n${transcript.join("\n")}\n--- end ---\n`);
  await db.$disconnect();
});
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "WebhookEvent","AuditLog","Refund","OrderEvent","SupplierOrder","SupplierReliability","OrderItem","Order","CartItem","Cart","Coupon","SupplierVariant","SupplierListing","Variant","Product","Category","Supplier","ControlSettings" RESTART IDENTITY CASCADE`);
  h.stripeCalls.length = 0;
});

async function trackPageText(number: string, email: string): Promise<string> {
  const r = await lookupOrder(db, { number, email, ip: null });
  if (!r.ok) return `lookup ${r.reason}`;
  return renderToStaticMarkup(createElement("div", null, createElement(TrackedOrderView, { order: r.order }))).replace(/<[^>]+>/g, " | ").replace(/(\s*\|\s*)+/g, " | ");
}

async function runRefundAction(orderId: string, amount: string, reason: string): Promise<string> {
  const fd = new FormData();
  fd.set("orderId", orderId);
  fd.set("amount", amount);
  fd.set("reason", reason);
  const thrown = await refundAction(fd).then(() => null, (e: unknown) => e);
  if (!(thrown instanceof h.RedirectSignal)) throw thrown;
  return decodeURIComponent(thrown.url.split("msg=")[1] ?? "");
}

describe("simulated paid order, end to end", () => {
  it("cart, payment, supplier failure and recovery, tracking, customer page, partial refund, live-key refusal", async () => {
    // Sandbox catalogue and owner controls.
    const supplier = new MockSupplier(mockCatalog(20));
    await importFromSupplier(db, supplier, { pagesPerKeyword: 1, pageSize: 20 });
    await db.controlSettings.upsert({ where: { id: "singleton" }, update: controls, create: { id: "singleton", ...controls } });
    // The owner also raised the automation limits (src/lib/automation/limits.ts) to fit this order.
    const limits = { maxSpendPerOrderCents: 1_000_000, maxSupplierSpendPerDayCents: 10_000_000, maxOrdersPerHour: 1000 };
    await db.automationSettings.upsert({ where: { id: "singleton" }, update: limits, create: { id: "singleton", ...limits } });
    const adapters = new Map<string, SupplierAdapter>([["mock", supplier]]);
    say("1. sandbox catalogue imported, owner controls set (supplier orders enabled, caps set)");

    // Live checkout stays refused until the owner enables it.
    expect(() => assertCheckoutAllowed(controls, "sk_live_sim_should_refuse")).toThrow("live checkout not authorised by owner");
    say("2. live checkout key refused while the owner has not enabled it");

    // Cart: prices come from the database, not the browser.
    const variant = await db.variant.findFirstOrThrow({ where: { available: true, product: { published: true } }, orderBy: { sku: "asc" } });
    await addToCart("sim-cart-1", variant.id, 2);
    const lines = await getCartLines("sim-cart-1");
    expect(lines).toHaveLength(1);
    expect(lines[0].quantity).toBe(2);
    const prepared = await prepareCheckout(db, lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })));
    say(`3. cart: 2 x ${lines[0].title}, total ${prepared.totalCents} cents from database prices`);

    // Pending order, then payment confirmed with a fake Stripe session.
    const pending = await createPendingOrder(db, prepared, "pending@checkout", "cs_sim_1");
    expect(pending.status).toBe("PENDING_PAYMENT");
    const session = {
      id: "cs_sim_1", payment_status: "paid", payment_intent: "pi_sim_1",
      customer_details: { email: EMAIL, name: "Sim Buyer", phone: null, address: { line1: "1 Main St", city: "Wheaton", state: "IL", postal_code: "60187", country: "US" } },
    } as unknown as Stripe.Checkout.Session;
    expect(await markOrderPaid(db, session)).toMatchObject({ orderId: pending.id, changed: true });
    expect((await db.order.findUniqueOrThrow({ where: { id: pending.id } })).status).toBe("PAID");
    say(`4. order ${pending.number} PENDING_PAYMENT -> PAID via fake checkout session`);

    // Supplier rejects the first order: backoff, then the retry submits exactly once.
    supplier.failNextOrder = true;
    const t0 = new Date();
    const failed = await submitOrderToSuppliers(db, pending.id, adapters, controls, { now: t0 });
    expect(failed[0]).toMatchObject({ outcome: "FAILED", reason: "retryable: simulated supplier failure" });
    const waiting = await retryDueSupplierOrders(db, adapters, controls, new Date(t0.getTime() + 60_000));
    expect(waiting).toEqual([]);
    const recovered = await retryDueSupplierOrders(db, adapters, controls, new Date(t0.getTime() + SUPPLIER_RETRY_BASE_MS + 1));
    expect(recovered[0].results[0].outcome).toBe("SUBMITTED");
    expect(supplier.submitted.size).toBe(1);
    expect((await db.order.findUniqueOrThrow({ where: { id: pending.id } })).status).toBe("SUBMITTED_TO_SUPPLIER");
    say("5. supplier rejected the order; retried after 5 minutes; submitted once (1 supplier order)");

    // Tracking from the supplier.
    const tr = await syncTracking(db, adapters);
    expect(tr).toMatchObject({ checked: 1, updated: 1 });
    expect((await db.order.findUniqueOrThrow({ where: { id: pending.id } })).status).toBe("SHIPPED");
    const shipment = await db.supplierOrder.findFirstOrThrow({ where: { orderId: pending.id } });
    expect(shipment).toMatchObject({ trackingNumber: "MOCK123456", carrier: "MockPost", trackingStatus: "SHIPPED" });
    say(`6. tracking stored on the supplier order: ${shipment.carrier} ${shipment.trackingNumber}, order SHIPPED`);

    const shippedPage = await trackPageText(pending.number, EMAIL);
    expect(shippedPage).toContain("MockPost tracking MOCK123456");
    expect(shippedPage).toContain("Shipped");
    expect(shippedPage).not.toContain("simulated supplier failure");
    say(`7. /track shows: "${shippedPage.replace(/\s+/g, " ").slice(0, 260)}..."`);

    // Partial refund through the admin action (Stripe is the fake gateway).
    const total = pending.totalCents;
    const partial = await runRefundAction(pending.id, "5.00", "sim: one item damaged");
    expect(partial).toContain("refund recorded");
    expect(h.stripeCalls).toHaveLength(1);
    expect(h.stripeCalls[0].params).toMatchObject({ payment_intent: "pi_sim_1", amount: 500 });
    const afterPartial = await db.order.findUniqueOrThrow({ where: { id: pending.id } });
    expect(afterPartial).toMatchObject({ status: "PARTIALLY_REFUNDED", refundedCents: 500 });
    say(`8. admin partial refund of $5.00 accepted by the fake Stripe test client; order PARTIALLY_REFUNDED (${partial})`);

    // Over-refund attempt through the same action is refused, with no Stripe call.
    const overMsg = await runRefundAction(pending.id, ((total - 500 + 100) / 100).toFixed(2), "sim: over-refund attempt");
    expect(overMsg).toContain("would exceed the paid total");
    expect(h.stripeCalls).toHaveLength(1);
    say("9. over-refund attempt refused by the action; no Stripe call made");

    // Live key: refunds refused before any Stripe client is built.
    process.env.STRIPE_SECRET_KEY = "sk_live_sim_should_refuse";
    try {
      const liveMsg = await runRefundAction(pending.id, "1.00", "sim: live attempt");
      expect(liveMsg).toContain("only enabled in Stripe test mode");
    } finally {
      process.env.STRIPE_SECRET_KEY = "sk_test_sim_placeholder_not_real";
    }
    expect(h.stripeCalls).toHaveLength(1);
    say("10. live-key refund attempt refused; no Stripe call made");

    // Customer page after the refund.
    const refundedPage = await trackPageText(pending.number, EMAIL);
    expect(refundedPage).toContain("Refunded $5.00 of");
    expect(refundedPage).toContain("partially refunded");
    expect(refundedPage).toContain("Refund issued");
    expect(refundedPage).toContain("Shipped");
    say("11. /track now shows the partial refund and a customer-safe timeline");

    // A redelivered Stripe event changes nothing.
    const evt = { id: "evt_sim_1", object: "event", type: "checkout.session.completed", data: { object: session } } as unknown as Stripe.Event;
    expect((await handleStripeEvent(db, evt, { fulfil: async () => undefined })).status).toBe("PROCESSED");
    expect((await handleStripeEvent(db, evt, { fulfil: async () => undefined })).status).toBe("DUPLICATE");
    expect((await db.order.findUniqueOrThrow({ where: { id: pending.id } })).status).toBe("PARTIALLY_REFUNDED");
    say("12. redelivered checkout event recorded once and reported DUPLICATE; order unchanged");

    // Audit trail, owner view.
    const types = (await db.orderEvent.findMany({ where: { orderId: pending.id }, orderBy: { createdAt: "asc" }, select: { type: true } })).map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(["PAID", "SUPPLIER_FAILED", "SUBMITTED", "SHIPPED", "REFUND_PENDING", "REFUND"]));
    expect(types).not.toContain("ATTENTION");
    say(`13. order events: ${types.join(", ")}`);
  });
});
