import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createCancellationRequest, denyCancellation, processCancellation, sweepCancellations } from "../returns/cancellation";
import { issueRefund, RefundError } from "../payments/refunds";
import { reconcilePendingRefunds, RECONCILE_GRACE_MS } from "../payments/refund-recovery";
import { MockSupplier } from "../supplier/mock/adapter";
import { SupplierError, type SupplierAdapter } from "../supplier/types";
import { handleCJMessage, reprocessFailedCJEvents } from "../supplier/cj/webhook";
import { saveSupportPolicy, getSupportPolicy } from "../support/policy";
import { makeDb, TRUNCATE_ALL, seedOrder, fakeStripe } from "./returns-helpers";

const db = makeDb();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => { await db.$executeRawUnsafe(TRUNCATE_ALL); });

const mock = () => new Map<string, SupplierAdapter>([["mock", new MockSupplier([])]]);
const refusing = (): Map<string, SupplierAdapter> => {
  const a = new MockSupplier([]);
  a.cancelOrder = async () => { throw new SupplierError("cancel not supported", "mock", false); };
  return new Map([["mock", a]]);
};
const deps = (adapters: Map<string, SupplierAdapter>, f = fakeStripe()) => ({ adapters, mode: "test" as const, gateway: () => f.gateway, f });

/** The money invariant: refundedCents equals the sum of PENDING and SUCCEEDED refunds and never passes the total. */
async function assertMoney(orderId: string) {
  const o = await db.order.findUniqueOrThrow({ where: { id: orderId } });
  const rows = await db.refund.findMany({ where: { orderId } });
  const held = rows.filter((r) => r.status !== "FAILED").reduce((n, r) => n + r.amountCents, 0);
  expect(o.refundedCents).toBe(held);
  expect(o.refundedCents).toBeLessThanOrEqual(o.totalCents);
  expect(o.refundedCents).toBeGreaterThanOrEqual(0);
}

describe("cancellation before shipment", () => {
  it("cancels the supplier order by API, moves the order to CANCELLED and refunds the full total once", async () => {
    const { order, so } = await seedOrder(db, { status: "SUBMITTED_TO_SUPPLIER", supplier: { status: "CONFIRMED" } });
    const r = await createCancellationRequest(db, order.id, { source: "CUSTOMER", reason: "changed my mind" });
    expect(r.ok && !r.existing).toBe(true);
    const d = deps(mock());
    const out = await processCancellation(db, (r as { id: string }).id, d);
    expect(out.status).toBe("COMPLETED");
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("CANCELLED");
    expect((await db.supplierOrder.findUniqueOrThrow({ where: { id: so!.id } })).status).toBe("CANCELLED");
    expect(d.f.created).toHaveLength(1);
    expect(d.f.created[0].params.amount).toBe(order.totalCents);
    expect((await db.refund.findFirstOrThrow({ where: { orderId: order.id } }))).toMatchObject({ source: "CANCELLATION", status: "SUCCEEDED" });
    await assertMoney(order.id);
    // Processing again is a no-op: the money moved once.
    expect((await processCancellation(db, (r as { id: string }).id, d)).status).toBe("SKIPPED");
    expect(d.f.created).toHaveLength(1);
  });

  it("flags and stops when the supplier cannot cancel by API: no cancel, no refund until the owner confirms", async () => {
    const { order, so } = await seedOrder(db, { status: "SUBMITTED_TO_SUPPLIER", supplier: { status: "CONFIRMED" } });
    const r = (await createCancellationRequest(db, order.id, { source: "CUSTOMER" })) as { id: string };
    const d = deps(refusing());
    expect((await processCancellation(db, r.id, d)).status).toBe("NEEDS_ATTENTION");
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("SUBMITTED_TO_SUPPLIER");
    expect((await db.supplierOrder.findUniqueOrThrow({ where: { id: so!.id } })).flaggedAt).not.toBeNull();
    expect(d.f.created).toHaveLength(0);
    expect(await db.orderEvent.count({ where: { orderId: order.id, type: "ATTENTION" } })).toBe(1);
    // Owner cancels it in the supplier dashboard and confirms.
    const done = await processCancellation(db, r.id, d, { supplierConfirmed: true });
    expect(done.status).toBe("COMPLETED");
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("CANCELLED");
    expect(d.f.created).toHaveLength(1);
    await assertMoney(order.id);
  });

  it("a PAID order never sent to a supplier cancels straight away", async () => {
    const { order } = await seedOrder(db, { status: "PAID", supplier: null });
    const r = (await createCancellationRequest(db, order.id, { source: "OWNER" })) as { id: string };
    expect((await processCancellation(db, r.id, deps(mock()))).status).toBe("COMPLETED");
  });

  it("refuses once anything has shipped, at request time and at processing time", async () => {
    const shipped = await seedOrder(db, { status: "SHIPPED" });
    expect((await createCancellationRequest(db, shipped.order.id, { source: "CUSTOMER" })).ok).toBe(false);
    const { order, so } = await seedOrder(db, { status: "SUBMITTED_TO_SUPPLIER", supplier: { status: "CONFIRMED" } });
    const r = (await createCancellationRequest(db, order.id, { source: "CUSTOMER" })) as { id: string };
    await db.supplierOrder.update({ where: { id: so!.id }, data: { status: "SHIPPED" } });
    const d = deps(mock());
    expect((await processCancellation(db, r.id, d)).status).toBe("DENIED");
    expect(d.f.created).toHaveLength(0);
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("SUBMITTED_TO_SUPPLIER");
  });

  it("one open request per order, and two workers cannot both carry it out", async () => {
    const { order } = await seedOrder(db, { status: "PAID", supplier: null });
    const a = (await createCancellationRequest(db, order.id, { source: "CUSTOMER" })) as { id: string };
    const b = (await createCancellationRequest(db, order.id, { source: "CUSTOMER" })) as { id: string; existing: boolean };
    expect(b).toMatchObject({ id: a.id, existing: true });
    const f = fakeStripe();
    const results = await Promise.all([processCancellation(db, a.id, deps(mock(), f)), processCancellation(db, a.id, deps(mock(), f))]);
    expect(results.map((r) => r.status).sort()).toEqual(["COMPLETED", "SKIPPED"]);
    expect(f.created).toHaveLength(1);
    await assertMoney(order.id);
  });

  it("a refund that fails leaves the order CANCELLED and the request resumable, and the sweep finishes it", async () => {
    const { order } = await seedOrder(db, { status: "PAID", supplier: null });
    const r = (await createCancellationRequest(db, order.id, { source: "CUSTOMER" })) as { id: string };
    const bad = fakeStripe({ failWith: Object.assign(new Error("card_declined"), { type: "StripeInvalidRequestError" }) });
    expect((await processCancellation(db, r.id, deps(mock(), bad))).status).toBe("NEEDS_ATTENTION");
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("CANCELLED");
    await assertMoney(order.id);
    const good = fakeStripe();
    const swept = await sweepCancellations(db, deps(mock(), good));
    expect(swept.map((s) => s.status)).toEqual(["COMPLETED"]);
    expect(good.created).toHaveLength(1);
    await assertMoney(order.id);
  });

  it("the sweep respects the auto-cancel policy and owners can deny", async () => {
    const { order } = await seedOrder(db, { status: "PAID", supplier: null });
    const r = (await createCancellationRequest(db, order.id, { source: "CUSTOMER" })) as { id: string };
    await saveSupportPolicy(db, { ...(await getSupportPolicy(db)), autoCancelBeforeShipment: false });
    expect(await sweepCancellations(db, deps(mock()))).toEqual([]);
    expect(await denyCancellation(db, r.id, "no")).toBe(true);
    expect(await denyCancellation(db, r.id, "again")).toBe(false);
  });
});

describe("refunds before shipment follow policy", () => {
  const base = (orderId: string, amountCents: number, f = fakeStripe()) => ({ orderId, amountCents, reason: "goodwill", mode: "test" as const, gateway: () => f.gateway });
  it("is refused by default and allowed (partial only) when the owner opts in", async () => {
    const { order } = await seedOrder(db, { status: "PAID" });
    await expect(issueRefund(db, base(order.id, 500))).rejects.toThrow("refunds need a shipped order");
    await saveSupportPolicy(db, { ...(await getSupportPolicy(db)), allowPreShipPartialRefund: true });
    const f = fakeStripe();
    const r = await issueRefund(db, base(order.id, 500, f));
    expect(r.orderStatus).toBe("PAID"); // status is untouched, fulfilment continues
    await expect(issueRefund(db, base(order.id, order.totalCents - 500))).rejects.toThrow("must be a cancellation");
    await assertMoney(order.id);
  });
  it("a CANCELLED order can be refunded up to what remains, never beyond", async () => {
    const { order } = await seedOrder(db, { status: "CANCELLED" });
    await issueRefund(db, base(order.id, 1000));
    await expect(issueRefund(db, base(order.id, order.totalCents))).rejects.toThrow(RefundError);
    await issueRefund(db, base(order.id, order.totalCents - 1000));
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("CANCELLED");
    await assertMoney(order.id);
  });
  it("concurrent refunds never exceed the paid total", async () => {
    const { order } = await seedOrder(db, { status: "DELIVERED", price: 1000, qty: 1 });
    const f = fakeStripe();
    const res = await Promise.allSettled(Array.from({ length: 5 }, () => issueRefund(db, base(order.id, 400, f))));
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    await assertMoney(order.id);
  });
});

describe("PENDING refund reconciliation", () => {
  const T0 = new Date("2026-12-07T12:00:00Z");
  async function pendingRefund(opts: { age?: number; amount?: number; status?: "SHIPPED" } = {}) {
    const { order } = await seedOrder(db, { status: opts.status ?? "SHIPPED", price: 5000, qty: 1 });
    const amount = opts.amount ?? 1500;
    await db.order.update({ where: { id: order.id }, data: { refundedCents: amount } });
    const row = await db.refund.create({ data: { orderId: order.id, amountCents: amount, status: "PENDING", createdAt: new Date(T0.getTime() - (opts.age ?? 60 * 60_000)) } });
    return { order, row };
  }
  const run = (f = fakeStripe(), now = T0) => reconcilePendingRefunds(db, { mode: "test", gateway: () => f.gateway, now });

  it("settles a refund Stripe already created, by metadata, without creating a second one", async () => {
    const { order, row } = await pendingRefund();
    const f = fakeStripe();
    f.store.push({ id: "re_existing", status: "succeeded", amount: 1500, metadata: { refund_id: row.id } });
    const rep = await run(f);
    expect(rep).toMatchObject({ checked: 1, settled: 1 });
    expect(f.created).toHaveLength(0);
    expect(await db.refund.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: "SUCCEEDED", stripeRefundId: "re_existing" });
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("PARTIALLY_REFUNDED");
    await assertMoney(order.id);
    // A second sweep finds nothing to do.
    expect((await run(f)).checked).toBe(0);
  });
  it("re-sends with the same idempotency key when Stripe has no record, inside the safe window", async () => {
    const { order, row } = await pendingRefund({ age: 60 * 60_000 });
    const f = fakeStripe();
    expect((await run(f)).settled).toBe(1);
    expect(f.created).toHaveLength(1);
    expect(f.created[0].options).toEqual({ idempotencyKey: `refund_${row.id}` });
    expect(f.created[0].params.metadata).toMatchObject({ refund_id: row.id });
    await assertMoney(order.id);
  });
  it("uses a fresh key after 23 hours, because the listing proved Stripe never created it", async () => {
    const { row } = await pendingRefund({ age: 30 * 3600_000 });
    const f = fakeStripe();
    await run(f);
    expect(f.created[0].options).toEqual({ idempotencyKey: `refund_${row.id}_recover` });
  });
  it("a definitive refusal releases the reservation", async () => {
    const { order, row } = await pendingRefund();
    const f = fakeStripe({ failWith: Object.assign(new Error("charge already refunded"), { type: "StripeInvalidRequestError", statusCode: 400 }) });
    expect((await run(f)).released).toBe(1);
    expect((await db.refund.findUniqueOrThrow({ where: { id: row.id } })).status).toBe("FAILED");
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).refundedCents).toBe(0);
    await assertMoney(order.id);
  });
  it("an ambiguous Stripe error keeps the money reserved for the next sweep", async () => {
    const { order, row } = await pendingRefund();
    const f = fakeStripe({ failWith: Object.assign(new Error("socket hang up"), { type: "StripeConnectionError" }) });
    expect((await run(f)).stillPending).toBe(1);
    expect((await db.refund.findUniqueOrThrow({ where: { id: row.id } })).status).toBe("PENDING");
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).refundedCents).toBe(1500);
  });
  it("leaves fresh rows alone, and does nothing outside test mode", async () => {
    await pendingRefund({ age: RECONCILE_GRACE_MS - 1000 });
    const f = fakeStripe();
    expect((await run(f)).checked).toBe(0);
    await pendingRefund();
    const live = await reconcilePendingRefunds(db, { mode: "live", gateway: () => { throw new Error("must not be called"); }, now: T0 });
    expect(live.checked).toBe(0);
  });
  it("issueRefund keeps an ambiguous failure PENDING instead of releasing money Stripe may have sent", async () => {
    const { order } = await seedOrder(db, { status: "DELIVERED" });
    const f = fakeStripe({ failWith: Object.assign(new Error("timeout"), { type: "StripeConnectionError" }) });
    await expect(issueRefund(db, { orderId: order.id, amountCents: 700, reason: "x", mode: "test", gateway: () => f.gateway })).rejects.toThrow("reconciled automatically");
    expect((await db.refund.findFirstOrThrow({ where: { orderId: order.id } })).status).toBe("PENDING");
    await assertMoney(order.id);
  });
});

describe("CJ webhook failures are reprocessed", () => {
  it("a FAILED message is retried after its backoff and applied once; CJ cancel queues a supplier cancellation", async () => {
    const { order, so } = await seedOrder(db, { status: "SUBMITTED_TO_SUPPLIER", supplier: { code: "cj", status: "CONFIRMED", external: "CJ-9" } });
    const msg = { messageId: "m-cancel", type: "ORDER", messageType: "UPDATE", params: { cjOrderId: "CJ-9", orderStatus: "CANCELLED" } };
    // Simulate a failure at first delivery: the event exists as FAILED with its retry time in the past.
    await db.webhookEvent.create({ data: { source: "cj", messageId: msg.messageId, type: "ORDER", payload: msg, status: "FAILED", error: "db down", attempts: 1, nextAttemptAt: new Date(Date.now() - 1000) } });
    expect((await handleCJMessage(db, msg)).status).toBe("DUPLICATE");
    const rep = await reprocessFailedCJEvents(db);
    expect(rep).toMatchObject({ attempted: 1, processed: 1 });
    expect((await db.webhookEvent.findFirstOrThrow({ where: { messageId: "m-cancel" } })).status).toBe("PROCESSED");
    expect((await db.supplierOrder.findUniqueOrThrow({ where: { id: so!.id } })).status).toBe("CANCELLED");
    expect(await db.cancellationRequest.count({ where: { orderId: order.id, source: "SUPPLIER" } })).toBe(1);
    expect((await reprocessFailedCJEvents(db)).attempted).toBe(0);
    // The supplier-initiated request is not refunded automatically unless the owner allows it.
    const f = fakeStripe();
    expect(await sweepCancellations(db, { adapters: mock(), mode: "test", gateway: () => f.gateway })).toEqual([]);
    expect(f.created).toHaveLength(0);
    await saveSupportPolicy(db, { ...(await getSupportPolicy(db)), autoRefundOnSupplierCancel: true });
    expect((await sweepCancellations(db, { adapters: mock(), mode: "test", gateway: () => f.gateway }))[0].status).toBe("COMPLETED");
    expect(f.created).toHaveLength(1);
    await assertMoney(order.id);
  });
  it("gives up after the attempt limit", async () => {
    const msg = { messageId: "m-bad", type: "ORDER", params: { cjOrderId: "x" } };
    await db.webhookEvent.create({ data: { source: "cj", messageId: msg.messageId, type: "ORDER", payload: msg, status: "FAILED", attempts: 6, nextAttemptAt: null } });
    expect(await reprocessFailedCJEvents(db)).toMatchObject({ attempted: 0, exhausted: 1 });
  });
});

void vi;
