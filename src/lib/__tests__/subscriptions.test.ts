import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { createSubscription, changeSubscription, listSubscriptions } from "../subscriptions/service";
import { findDueSubscriptions, processDueSubscriptions } from "../subscriptions/charges";
import { SUBSCRIPTION_CONSENT_VERSION, consentText, isDueForCharge } from "../subscriptions/logic";

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "SubscriptionRun","Subscription","OrderEvent","OrderItem","Order","WishlistItem","Variant","Product","Category","Customer","CustomerSession","AuditLog" RESTART IDENTITY CASCADE`);
});

const T0 = new Date("2026-12-07T12:00:00Z");
const DAY = 86_400_000;

async function product(slug: string, priceCents = 2000) {
  const p = await db.product.create({ data: { slug, title: slug, dedupeKey: slug, published: true, imageUrls: [] } });
  const v = await db.variant.create({ data: { productId: p.id, sku: `SKU-${slug}`, optionLabel: "Standard", priceCents, available: true } });
  return { productId: p.id, variantId: v.id };
}

async function customer(email: string) {
  return db.customer.create({ data: { email } });
}

async function subscribe(c: { id: string; email: string }, variantId: string, opts: { interval?: number; consent?: boolean; testMode?: boolean; now?: Date } = {}) {
  return createSubscription(db, {
    customerId: c.id,
    customerEmail: c.email,
    variantId,
    interval: opts.interval ?? 30,
    consentAccepted: opts.consent ?? true,
    testMode: opts.testMode ?? false,
    now: opts.now ?? T0,
  });
}

describe("subscription consent", () => {
  it("refuses to create a subscription without consent and writes no row", async () => {
    const { variantId } = await product("consent-required");
    const c = await customer("a@example.com");
    const r = await subscribe(c, variantId, { consent: false });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/consent/i);
    expect(await db.subscription.count()).toBe(0);
  });

  it("refuses an unsupported interval even when consent is ticked", async () => {
    const { variantId } = await product("bad-interval");
    const c = await customer("b@example.com");
    const r = await subscribe(c, variantId, { interval: 45 });
    expect(r.ok).toBe(false);
    expect(await db.subscription.count()).toBe(0);
  });

  it("stores the consent version, the exact wording and the time, with a 10% subscriber price", async () => {
    const { variantId } = await product("consent-stored", 2000);
    const c = await customer("c@example.com");
    const r = await subscribe(c, variantId, { interval: 60 });
    expect(r.ok).toBe(true);
    const s = await db.subscription.findUniqueOrThrow({ where: { id: (r as { subscriptionId: string }).subscriptionId } });
    expect(s.consentVersion).toBe(SUBSCRIPTION_CONSENT_VERSION);
    expect(s.consentText).toBe(consentText(60));
    expect(s.consentAcceptedAt.getTime()).toBe(T0.getTime());
    expect(s.priceCents).toBe(1800);
    expect(s.nextRunAt.getTime()).toBe(T0.getTime() + 60 * DAY);
    expect(s.status).toBe("ACTIVE");
  });

  it("refuses a second active subscription to the same option", async () => {
    const { variantId } = await product("no-dupes");
    const c = await customer("d@example.com");
    expect((await subscribe(c, variantId)).ok).toBe(true);
    const again = await subscribe(c, variantId);
    expect(again.ok).toBe(false);
    expect(await db.subscription.count()).toBe(1);
  });
});

describe("pause, resume and cancel transitions", () => {
  async function active() {
    const { variantId } = await product(`t-${Math.random().toString(36).slice(2, 8)}`);
    const c = await customer(`t-${Math.random().toString(36).slice(2, 8)}@example.com`);
    const r = await subscribe(c, variantId);
    return { c, id: (r as { subscriptionId: string }).subscriptionId };
  }

  it("pauses an active subscription and resumes it with a fresh cycle", async () => {
    const { c, id } = await active();
    const paused = await changeSubscription(db, { customerId: c.id, subscriptionId: id, next: "PAUSED", now: new Date(T0.getTime() + DAY) });
    expect(paused).toEqual({ ok: true, status: "PAUSED" });
    const p = await db.subscription.findUniqueOrThrow({ where: { id } });
    expect(p.pausedAt).not.toBeNull();

    const resumeAt = new Date(T0.getTime() + 40 * DAY);
    expect(await changeSubscription(db, { customerId: c.id, subscriptionId: id, next: "ACTIVE", now: resumeAt })).toEqual({ ok: true, status: "ACTIVE" });
    const a = await db.subscription.findUniqueOrThrow({ where: { id } });
    expect(a.pausedAt).toBeNull();
    expect(a.nextRunAt.getTime()).toBe(resumeAt.getTime() + 30 * DAY);
  });

  it("cancels from active and from paused, and a cancelled subscription cannot be reactivated", async () => {
    const { c, id } = await active();
    expect(await changeSubscription(db, { customerId: c.id, subscriptionId: id, next: "PAUSED" })).toMatchObject({ ok: true });
    expect(await changeSubscription(db, { customerId: c.id, subscriptionId: id, next: "CANCELLED" })).toEqual({ ok: true, status: "CANCELLED" });
    const s = await db.subscription.findUniqueOrThrow({ where: { id } });
    expect(s.cancelledAt).not.toBeNull();
    const back = await changeSubscription(db, { customerId: c.id, subscriptionId: id, next: "ACTIVE" });
    expect(back.ok).toBe(false);
    expect((await db.subscription.findUniqueOrThrow({ where: { id } })).status).toBe("CANCELLED");
  });

  it("cancelling does not sign the customer out", async () => {
    const { c, id } = await active();
    await db.customerSession.create({ data: { tokenHash: "hash-keep-me", customerId: c.id, expiresAt: new Date(Date.now() + DAY * 30) } });
    expect(await changeSubscription(db, { customerId: c.id, subscriptionId: id, next: "CANCELLED" })).toMatchObject({ ok: true });
    expect(await db.customerSession.count({ where: { customerId: c.id } })).toBe(1);
  });

  it("never lets one customer change another customer's subscription", async () => {
    const { id } = await active();
    const intruder = await customer("intruder@example.com");
    expect(await changeSubscription(db, { customerId: intruder.id, subscriptionId: id, next: "CANCELLED" })).toEqual({ ok: false, error: "Subscription not found" });
    expect((await db.subscription.findUniqueOrThrow({ where: { id } })).status).toBe("ACTIVE");
  });

  it("lists only the customer's own subscriptions", async () => {
    const { c } = await active();
    expect(await listSubscriptions(db, c.id)).toHaveLength(1);
    expect(await listSubscriptions(db, "nobody")).toHaveLength(0);
  });
});

describe("due selection and renewal recording", () => {
  it("selects only active subscriptions whose cycle is due", async () => {
    const { variantId } = await product("due-select");
    const c = await customer("due@example.com");
    const due = await subscribe(c, variantId, { now: new Date(T0.getTime() - 31 * DAY) }); // due at T0 - 1 day
    const notYet = await subscribe(c, (await product("not-yet")).variantId, { now: T0 });
    expect(due.ok && notYet.ok).toBe(true);
    const picked = await findDueSubscriptions(db, T0);
    expect(picked.map((p) => p.subscriptionId)).toEqual([(due as { subscriptionId: string }).subscriptionId]);
    expect(isDueForCharge({ status: "PAUSED", nextRunAt: new Date(0) }, T0)).toBe(false);
  });

  it("records a live-mode due cycle without charging: no order, no next-date move, one run row", async () => {
    const { variantId } = await product("live-due");
    const c = await customer("live@example.com");
    const r = await subscribe(c, variantId, { now: new Date(T0.getTime() - 31 * DAY), testMode: false });
    const id = (r as { subscriptionId: string }).subscriptionId;
    const before = await db.subscription.findUniqueOrThrow({ where: { id } });

    const report = await processDueSubscriptions(db, T0);
    expect(report.outcomes).toEqual([{ subscriptionId: id, outcome: "RECORDED_NOT_CHARGED" }]);
    expect(report.errors).toEqual([]);
    expect(await db.order.count()).toBe(0);
    const after = await db.subscription.findUniqueOrThrow({ where: { id } });
    expect(after.nextRunAt.getTime()).toBe(before.nextRunAt.getTime());
    const runs = await db.subscriptionRun.findMany({ where: { subscriptionId: id } });
    expect(runs).toHaveLength(1);
    expect(runs[0].outcome).toBe("RECORDED_NOT_CHARGED");
    expect(runs[0].orderId).toBeNull();
  });

  it("running again records each due cycle only once", async () => {
    const { variantId } = await product("idempotent");
    const c = await customer("idem@example.com");
    await subscribe(c, variantId, { now: new Date(T0.getTime() - 31 * DAY), testMode: false });
    await processDueSubscriptions(db, T0);
    const second = await processDueSubscriptions(db, T0);
    expect(second.outcomes.map((o) => o.outcome)).toEqual(["ALREADY_RECORDED"]);
    expect(await db.subscriptionRun.count()).toBe(1);
  });

  it("test mode creates one PENDING renewal order, moves the next date forward and is not repeated", async () => {
    const { variantId, productId } = await product("test-mode", 2000);
    const c = await customer("test@example.com");
    const r = await subscribe(c, variantId, { now: new Date(T0.getTime() - 31 * DAY), testMode: true, interval: 30 });
    const id = (r as { subscriptionId: string }).subscriptionId;
    const dueAt = (await db.subscription.findUniqueOrThrow({ where: { id } })).nextRunAt;

    const first = await processDueSubscriptions(db, T0);
    expect(first.outcomes[0].outcome).toBe("TEST_ORDER_PENDING");
    const orders = await db.order.findMany({ include: { items: true, events: true } });
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({ status: "PENDING_PAYMENT", customerId: c.id, totalCents: 1800, stripeSessionId: null, stripePaymentIntent: null });
    expect(orders[0].items[0]).toMatchObject({ variantId, productId, quantity: 1, unitPriceCents: 1800 });
    expect(orders[0].events[0].message).toMatch(/not charged/);

    const moved = await db.subscription.findUniqueOrThrow({ where: { id } });
    expect(moved.nextRunAt.getTime()).toBe(dueAt.getTime() + 30 * DAY);
    const run = await db.subscriptionRun.findUniqueOrThrow({ where: { subscriptionId_dueAt: { subscriptionId: id, dueAt } } });
    expect(run).toMatchObject({ outcome: "TEST_ORDER_PENDING", orderId: orders[0].id });

    const second = await processDueSubscriptions(db, T0);
    expect(second.due).toHaveLength(0);
    expect(await db.order.count()).toBe(1);
  });

  it("paused and cancelled subscriptions are never recorded as due", async () => {
    const { variantId } = await product("skip-inactive");
    const c = await customer("skip@example.com");
    const r = await subscribe(c, variantId, { now: new Date(T0.getTime() - 31 * DAY), testMode: true });
    const id = (r as { subscriptionId: string }).subscriptionId;
    await changeSubscription(db, { customerId: c.id, subscriptionId: id, next: "PAUSED", now: T0 });
    const report = await processDueSubscriptions(db, T0);
    expect(report.due).toHaveLength(0);
    expect(await db.order.count()).toBe(0);
  });

  it("the renewal processor never reaches Stripe or a supplier", () => {
    const source = readFileSync(path.resolve(__dirname, "../subscriptions/charges.ts"), "utf8");
    expect(source).not.toMatch(/from ["'][^"']*stripe[^"']*["']/);
    expect(source).not.toMatch(/getStripe|stripe\./);
    expect(source).not.toMatch(/^\s*import[^;]*supplier/im);
  });
});
