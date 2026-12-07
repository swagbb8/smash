import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import Stripe from "stripe";
import { handleStripeEvent, retryStripeEvents, MAX_WEBHOOK_ATTEMPTS } from "../payments/stripe-events";
import { createPendingOrder } from "../payments/orders";
import { prepareCheckout } from "../payments/checkout";
import { POST } from "@/app/api/stripe/webhook/route";

const db = new PrismaClient();
const SECRET = "whsec_test_webhook_secret";
const savedSecret = process.env.STRIPE_WEBHOOK_SECRET;

beforeAll(async () => { await db.$connect(); process.env.STRIPE_WEBHOOK_SECRET = SECRET; });
afterAll(async () => {
  process.env.STRIPE_WEBHOOK_SECRET = savedSecret;
  await db.$disconnect();
});
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "WebhookEvent","AuditLog","OrderEvent","SupplierOrder","OrderItem","Order","Coupon","Variant","Product","Category","Supplier","ControlSettings" RESTART IDENTITY CASCADE`);
});
afterEach(() => vi.restoreAllMocks());

/** A pending order backed by a real product and variant, so prices and FKs are genuine. */
async function pendingOrder(sessionId: string, opts: { coupon?: string } = {}) {
  const p = await db.product.create({ data: { slug: `p-${sessionId}`, title: "Mug", dedupeKey: `k-${sessionId}`, published: true, imageUrls: [] } });
  const v = await db.variant.create({ data: { productId: p.id, sku: `S-${sessionId}`, optionLabel: "Std", priceCents: 2000, available: true } });
  if (opts.coupon) await db.coupon.create({ data: { code: opts.coupon, type: "FIXED", value: 300 } });
  const prepared = {
    subtotalCents: 2000, discountCents: opts.coupon ? 300 : 0, couponCode: opts.coupon, shippingCents: 599, totalCents: 2299 - (opts.coupon ? 300 : 0),
    lines: [{ variantId: v.id, productTitle: "Mug", optionLabel: "Std", quantity: 1, unitPriceCents: 2000 }],
  };
  return createPendingOrder(db, prepared, "pending@checkout", sessionId);
}

function checkoutEvent(eventId: string, sessionId: string, paymentStatus: "paid" | "unpaid" = "paid") {
  return {
    id: eventId, object: "event", type: "checkout.session.completed", api_version: null, created: 1, livemode: false, pending_webhooks: 0, request: null,
    data: {
      object: {
        id: sessionId, object: "checkout.session", payment_status: paymentStatus, payment_intent: "pi_hook_1",
        customer_details: { email: "buyer@example.com", name: "Pat", phone: null, address: { line1: "1 Main", city: "Wheaton", state: "IL", postal_code: "60187", country: "US" } },
      },
    },
  } as unknown as Stripe.Event;
}

function expiredEvent(eventId: string, sessionId: string) {
  return { id: eventId, object: "event", type: "checkout.session.expired", data: { object: { id: sessionId, object: "checkout.session" } } } as unknown as Stripe.Event;
}

function signedRequest(event: Stripe.Event, secret = SECRET): Request {
  const body = JSON.stringify(event);
  const header = Stripe.webhooks.generateTestHeaderString({ payload: body, secret });
  return new Request("http://localhost/api/stripe/webhook", { method: "POST", body, headers: { "stripe-signature": header } });
}

const noFulfil = { fulfil: async () => undefined };

describe("Stripe webhook: one record and one state change per event", () => {
  it("a duplicate delivery produces one state change, one event, one coupon use and one fulfilment", async () => {
    const order = await pendingOrder("cs_dup_1", { coupon: "SAVE3" });
    const fulfil = vi.fn(async () => undefined);
    const evt = checkoutEvent("evt_dup_1", "cs_dup_1");

    expect(await handleStripeEvent(db, evt, { fulfil })).toMatchObject({ status: "PROCESSED" });
    expect(await handleStripeEvent(db, evt, { fulfil })).toMatchObject({ status: "DUPLICATE" });

    const after = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.status).toBe("PAID");
    expect(after.stripePaymentIntent).toBe("pi_hook_1");
    expect(await db.orderEvent.count({ where: { orderId: order.id, type: "PAID" } })).toBe(1);
    expect((await db.coupon.findUniqueOrThrow({ where: { code: "SAVE3" } })).redemptions).toBe(1);
    expect(await db.webhookEvent.count({ where: { source: "stripe", messageId: "evt_dup_1" } })).toBe(1);
    expect(fulfil).toHaveBeenCalledTimes(1);
  });

  it("two concurrent deliveries of the same event still change state once", async () => {
    const order = await pendingOrder("cs_race_1");
    const fulfil = vi.fn(async () => undefined);
    const evt = checkoutEvent("evt_race_1", "cs_race_1");
    const results = await Promise.all([handleStripeEvent(db, evt, { fulfil }), handleStripeEvent(db, evt, { fulfil })]);
    expect(results.filter((r) => r.status === "PROCESSED")).toHaveLength(1);
    expect(results.every((r) => r.status === "PROCESSED" || r.status === "DUPLICATE" || r.status === "BUSY")).toBe(true);
    expect(await db.orderEvent.count({ where: { orderId: order.id, type: "PAID" } })).toBe(1);
    expect(fulfil).toHaveBeenCalledTimes(1);
  });

  it("records every event once, including types it does not act on", async () => {
    await handleStripeEvent(db, { id: "evt_other_1", object: "event", type: "customer.created", data: { object: {} } } as unknown as Stripe.Event, noFulfil);
    const row = await db.webhookEvent.findUniqueOrThrow({ where: { source_messageId: { source: "stripe", messageId: "evt_other_1" } } });
    expect(row.status).toBe("IGNORED");
    expect(row.error).toContain("unhandled event type");
  });

  it("writes an unpaid-session completion as ignored, not as paid", async () => {
    const order = await pendingOrder("cs_unpaid_1");
    const r = await handleStripeEvent(db, checkoutEvent("evt_unpaid_1", "cs_unpaid_1", "unpaid"), noFulfil);
    expect(r.status).toBe("IGNORED");
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("PENDING_PAYMENT");
  });
});

describe("Stripe webhook: signatures and unknown sessions", () => {
  it("rejects a bad signature with 400 and records nothing", async () => {
    const order = await pendingOrder("cs_sig_1");
    const res = await POST(signedRequest(checkoutEvent("evt_sig_1", "cs_sig_1"), "whsec_wrong_secret"));
    expect(res.status).toBe(400);
    expect(await db.webhookEvent.count()).toBe(0);
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("PENDING_PAYMENT");
  });

  it("rejects a request with no signature header", async () => {
    const res = await POST(new Request("http://localhost/api/stripe/webhook", { method: "POST", body: "{}" }));
    expect(res.status).toBe(400);
  });

  it("accepts a correctly signed event through the route and processes it", async () => {
    await pendingOrder("cs_route_1");
    const res = await POST(signedRequest(checkoutEvent("evt_route_1", "cs_route_1")));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ received: true, status: "PROCESSED" });
  });

  it("records an event for an unknown session as ignored and does not throw", async () => {
    const fulfil = vi.fn(async () => undefined);
    const r = await handleStripeEvent(db, checkoutEvent("evt_unknown_1", "cs_nobody_home"), { fulfil });
    expect(r).toEqual({ status: "IGNORED", detail: "no order for this checkout session" });
    expect(fulfil).not.toHaveBeenCalled();
    const row = await db.webhookEvent.findUniqueOrThrow({ where: { source_messageId: { source: "stripe", messageId: "evt_unknown_1" } } });
    expect(row.status).toBe("IGNORED");
  });

  it("answers 200 for an unknown session through the route, so Stripe does not keep retrying it", async () => {
    const res = await POST(signedRequest(checkoutEvent("evt_unknown_route", "cs_missing")));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "IGNORED" });
  });
});

describe("Stripe webhook: retries after a failed attempt", () => {
  it("a failed fulfilment is recorded as FAILED, then retried by the worker once due", async () => {
    const order = await pendingOrder("cs_retry_1");
    const fulfil = vi.fn().mockRejectedValueOnce(new Error("database connection reset")).mockResolvedValue(undefined);
    const evt = checkoutEvent("evt_retry_1", "cs_retry_1");
    const t0 = new Date("2026-12-06T12:00:00Z");

    const first = await handleStripeEvent(db, evt, { fulfil }, t0);
    expect(first).toMatchObject({ status: "FAILED", detail: "database connection reset" });
    const failed = await db.webhookEvent.findUniqueOrThrow({ where: { source_messageId: { source: "stripe", messageId: "evt_retry_1" } } });
    expect(failed).toMatchObject({ status: "FAILED", attempts: 1 });
    expect(failed.nextAttemptAt!.getTime()).toBeGreaterThan(t0.getTime());
    // The payment itself was recorded before fulfilment failed.
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("PAID");

    const early = await retryStripeEvents(db, { fulfil }, t0);
    expect(early.attempted).toBe(0);

    const later = new Date(t0.getTime() + 10 * 60_000);
    const retried = await retryStripeEvents(db, { fulfil }, later);
    expect(retried).toMatchObject({ attempted: 1, processed: 1, failed: 0 });
    expect(fulfil).toHaveBeenCalledTimes(2);
    const done = await db.webhookEvent.findUniqueOrThrow({ where: { source_messageId: { source: "stripe", messageId: "evt_retry_1" } } });
    expect(done).toMatchObject({ status: "PROCESSED", attempts: 2, error: null });
    expect(await db.orderEvent.count({ where: { orderId: order.id, type: "PAID" } })).toBe(1);
  });

  it("stops retrying after the attempt limit and reports the event as exhausted", async () => {
    await pendingOrder("cs_exhaust_1");
    const fulfil = vi.fn(async () => { throw new Error("supplier api down"); });
    let now = new Date("2026-12-06T12:00:00Z");
    await handleStripeEvent(db, checkoutEvent("evt_exhaust_1", "cs_exhaust_1"), { fulfil }, now);
    for (let i = 0; i < MAX_WEBHOOK_ATTEMPTS + 2; i++) {
      now = new Date(now.getTime() + 24 * 3600_000);
      await retryStripeEvents(db, { fulfil }, now);
    }
    const row = await db.webhookEvent.findUniqueOrThrow({ where: { source_messageId: { source: "stripe", messageId: "evt_exhaust_1" } } });
    expect(row.attempts).toBe(MAX_WEBHOOK_ATTEMPTS);
    expect(row.status).toBe("FAILED");
    expect(fulfil).toHaveBeenCalledTimes(MAX_WEBHOOK_ATTEMPTS);
  });

  it("an expired checkout fails only an unpaid order, and a second expiry changes nothing", async () => {
    const unpaid = await pendingOrder("cs_exp_1");
    const paid = await pendingOrder("cs_exp_2");
    await handleStripeEvent(db, checkoutEvent("evt_pay_exp", "cs_exp_2"), noFulfil);

    expect(await handleStripeEvent(db, expiredEvent("evt_exp_1", "cs_exp_1"), noFulfil)).toMatchObject({ status: "PROCESSED" });
    expect((await db.order.findUniqueOrThrow({ where: { id: unpaid.id } })).status).toBe("EXPIRED");
    expect(await db.orderEvent.count({ where: { orderId: unpaid.id, type: "EXPIRED" } })).toBe(1);

    expect(await handleStripeEvent(db, expiredEvent("evt_exp_2", "cs_exp_2"), noFulfil)).toMatchObject({ status: "IGNORED" });
    expect((await db.order.findUniqueOrThrow({ where: { id: paid.id } })).status).toBe("PAID");
    expect(await handleStripeEvent(db, expiredEvent("evt_exp_3", "cs_exp_1"), noFulfil)).toMatchObject({ status: "IGNORED", detail: "order already EXPIRED" });
  });
});
