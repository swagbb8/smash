import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import Stripe from "stripe";
import { importFromSupplier } from "../automation/import";
import { submitOrderToSuppliers, retryDueSupplierOrders, MAX_SUPPLIER_ATTEMPTS, SUPPLIER_RETRY_BASE_MS } from "../automation/fulfillment";
import { prepareCheckout } from "../payments/checkout";
import { createPendingOrder, markOrderPaid } from "../payments/orders";
import { MockSupplier } from "../supplier/mock/adapter";
import { mockCatalog } from "../supplier/mock/catalog";
import type { ControlState } from "../commerce/controls";
import type { SupplierAdapter } from "../supplier/types";

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });

const controlsOn: ControlState = {
  liveCheckoutEnabled: false, supplierOrdersEnabled: true, emergencyShutdown: false,
  dailySupplierSpendCapCents: 10_000_000, perOrderSupplierCapCents: 1_000_000,
};

beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "WebhookEvent","OrderEvent","SupplierOrder","SupplierReliability","OrderItem","Order","CartItem","Cart","SupplierVariant","SupplierListing","Variant","Product","Category","Supplier","ControlSettings","AuditLog","Refund" RESTART IDENTITY CASCADE`);
});

/** A paid order whose only line is stocked by the mock supplier. */
async function paidOrder(email: string) {
  const supplier = new MockSupplier(mockCatalog(10));
  await importFromSupplier(db, supplier, { pagesPerKeyword: 1, pageSize: 10 });
  const v = await db.variant.findFirst({ where: { available: true, product: { published: true } } });
  const prepared = await prepareCheckout(db, [{ variantId: v!.id, quantity: 1 }]);
  const order = await createPendingOrder(db, prepared, email, `cs_${email}`);
  await markOrderPaid(db, { id: `cs_${email}`, payment_intent: null, customer_details: { email, address: {}, name: "" } } as unknown as Stripe.Checkout.Session);
  const adapters = new Map<string, SupplierAdapter>([["mock", supplier]]);
  return { order, supplier, adapters };
}

const HOUR = 3600_000;

describe("supplier failures are retried with backoff", () => {
  it("waits out the backoff window before retrying, then submits exactly one supplier order", async () => {
    const { order, supplier, adapters } = await paidOrder("retry@example.com");
    const t0 = new Date("2026-12-06T10:00:00Z");
    supplier.failNextOrder = true;

    expect((await submitOrderToSuppliers(db, order.id, adapters, controlsOn, { now: t0 }))[0].outcome).toBe("FAILED");
    const so = await db.supplierOrder.findFirstOrThrow({ where: { orderId: order.id } });
    expect(so).toMatchObject({ status: "FAILED", attempts: 1, lastError: "simulated supplier failure" });
    expect(so.nextAttemptAt!.getTime()).toBe(t0.getTime() + SUPPLIER_RETRY_BASE_MS);

    const tooSoon = await submitOrderToSuppliers(db, order.id, adapters, controlsOn, { now: new Date(t0.getTime() + 60_000) });
    expect(tooSoon[0]).toMatchObject({ outcome: "SKIPPED" });
    expect(tooSoon[0].reason).toContain("retry scheduled");
    expect(supplier.submitted.size).toBe(0);

    const due = await submitOrderToSuppliers(db, order.id, adapters, controlsOn, { now: new Date(t0.getTime() + SUPPLIER_RETRY_BASE_MS + 1) });
    expect(due[0].outcome).toBe("SUBMITTED");
    expect(supplier.submitted.size).toBe(1);
    expect(await db.supplierOrder.count({ where: { orderId: order.id } })).toBe(1);
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("SUBMITTED_TO_SUPPLIER");
    expect(await db.orderEvent.count({ where: { orderId: order.id, type: "SUPPLIER_FAILED" } })).toBe(1);
    expect(await db.orderEvent.count({ where: { orderId: order.id, type: "ATTENTION" } })).toBe(0);
  });

  it("gives up after three retries and flags the order for the owner, then leaves it alone", async () => {
    const { order, supplier, adapters } = await paidOrder("flag@example.com");
    let now = new Date("2026-12-06T10:00:00Z");
    for (let attempt = 1; attempt <= MAX_SUPPLIER_ATTEMPTS; attempt++) {
      supplier.failNextOrder = true;
      const r = await submitOrderToSuppliers(db, order.id, adapters, controlsOn, { now });
      expect(r[0].outcome).toBe("FAILED");
      const so = await db.supplierOrder.findFirstOrThrow({ where: { orderId: order.id } });
      expect(so.attempts).toBe(attempt);
      if (attempt < MAX_SUPPLIER_ATTEMPTS) {
        expect(so.flaggedAt).toBeNull();
        now = new Date(so.nextAttemptAt!.getTime() + 1);
      }
    }
    const flagged = await db.supplierOrder.findFirstOrThrow({ where: { orderId: order.id } });
    expect(flagged).toMatchObject({ status: "FAILED", attempts: MAX_SUPPLIER_ATTEMPTS, nextAttemptAt: null });
    expect(flagged.flaggedAt).not.toBeNull();
    expect(await db.orderEvent.count({ where: { orderId: order.id, type: "ATTENTION" } })).toBe(1);
    expect(await db.orderEvent.count({ where: { orderId: order.id, type: "SUPPLIER_FAILED" } })).toBe(MAX_SUPPLIER_ATTEMPTS - 1);

    // Further sweeps, far in the future, do not touch a flagged order.
    const sweep = await retryDueSupplierOrders(db, adapters, controlsOn, new Date(now.getTime() + 1000 * HOUR));
    expect(sweep).toEqual([]);
    const again = await submitOrderToSuppliers(db, order.id, adapters, controlsOn, { now: new Date(now.getTime() + 1000 * HOUR) });
    expect(again[0].reason).toContain("flagged for owner");
    expect(supplier.submitted.size).toBe(0);
    expect(await db.orderEvent.count({ where: { orderId: order.id, type: "ATTENTION" } })).toBe(1);
  });

  it("an owner's manual resubmission clears the flag and submits", async () => {
    const { order, supplier, adapters } = await paidOrder("manual@example.com");
    const now = new Date("2026-12-06T10:00:00Z");
    for (let i = 0; i < MAX_SUPPLIER_ATTEMPTS; i++) {
      supplier.failNextOrder = true;
      await submitOrderToSuppliers(db, order.id, adapters, controlsOn, { now: new Date(now.getTime() + i * 24 * HOUR) });
    }
    expect((await db.supplierOrder.findFirstOrThrow({ where: { orderId: order.id } })).flaggedAt).not.toBeNull();
    const r = await submitOrderToSuppliers(db, order.id, adapters, controlsOn, { now, manual: true });
    expect(r[0].outcome).toBe("SUBMITTED");
    const so = await db.supplierOrder.findFirstOrThrow({ where: { orderId: order.id } });
    expect(so).toMatchObject({ status: "CONFIRMED", flaggedAt: null, attempts: 0 });
  });

  it("the worker sweep retries only orders whose backoff has passed", async () => {
    const { order, supplier, adapters } = await paidOrder("sweep@example.com");
    const t0 = new Date("2026-12-06T10:00:00Z");
    supplier.failNextOrder = true;
    await submitOrderToSuppliers(db, order.id, adapters, controlsOn, { now: t0 });

    const notYet = await retryDueSupplierOrders(db, adapters, controlsOn, new Date(t0.getTime() + 60_000));
    expect(notYet).toEqual([]);

    const swept = await retryDueSupplierOrders(db, adapters, controlsOn, new Date(t0.getTime() + SUPPLIER_RETRY_BASE_MS + 1));
    expect(swept).toHaveLength(1);
    expect(swept[0].results[0].outcome).toBe("SUBMITTED");
    expect(supplier.submitted.size).toBe(1);
  });
});

describe("supplier submissions never duplicate", () => {
  it("two concurrent submissions create one supplier order", async () => {
    const { order, supplier, adapters } = await paidOrder("race@example.com");
    const results = await Promise.all([
      submitOrderToSuppliers(db, order.id, adapters, controlsOn),
      submitOrderToSuppliers(db, order.id, adapters, controlsOn),
    ]);
    expect(results.flat().filter((r) => r.outcome === "SUBMITTED")).toHaveLength(1);
    expect(await db.supplierOrder.count({ where: { orderId: order.id } })).toBe(1);
    expect(supplier.submitted.size).toBe(1);
  });

  it("an interrupted submission is recovered by replaying the same key, with no second order", async () => {
    const { order, supplier, adapters } = await paidOrder("stale@example.com");
    const sup = await db.supplier.findUniqueOrThrow({ where: { code: "mock" } });
    // The previous worker died after the supplier accepted the order but before we recorded it.
    const key = `${order.id}:mock`;
    supplier.submitted.set(key, { externalOrderId: `MOCK-${key}`, costCents: 0, status: "CONFIRMED" });
    const row = await db.supplierOrder.create({ data: { orderId: order.id, supplierId: sup.id, idempotencyKey: key, status: "PENDING", costCents: 500 } });
    await db.supplierOrder.update({ where: { id: row.id }, data: { updatedAt: new Date(Date.now() - 60 * 60_000) } });

    const r = await retryDueSupplierOrders(db, adapters, controlsOn);
    expect(r[0].results[0].outcome).toBe("SUBMITTED");
    expect(await db.supplierOrder.count({ where: { orderId: order.id } })).toBe(1);
    expect(supplier.submitted.size).toBe(1);
    expect((await db.supplierOrder.findUniqueOrThrow({ where: { id: row.id } })).externalOrderId).toBe(`MOCK-${key}`);
  });

  it("a fresh PENDING row is treated as in progress and not sent again", async () => {
    const { order, adapters, supplier } = await paidOrder("fresh@example.com");
    const sup = await db.supplier.findUniqueOrThrow({ where: { code: "mock" } });
    await db.supplierOrder.create({ data: { orderId: order.id, supplierId: sup.id, idempotencyKey: `${order.id}:mock`, status: "PENDING", costCents: 500 } });
    const r = await submitOrderToSuppliers(db, order.id, adapters, controlsOn);
    expect(r[0]).toMatchObject({ outcome: "SKIPPED", reason: "already submitted or in progress" });
    expect(supplier.submitted.size).toBe(0);
  });

  it("a failed row whose supplier no longer wins routing is flagged once, not retried forever", async () => {
    const { order, adapters, supplier } = await paidOrder("moved@example.com");
    const legacy = await db.supplier.create({ data: { code: "legacy", name: "Legacy" } });
    await db.supplierOrder.create({ data: { orderId: order.id, supplierId: legacy.id, idempotencyKey: `${order.id}:legacy`, status: "FAILED", lastError: "timeout", attempts: 1, costCents: 500 } });
    await submitOrderToSuppliers(db, order.id, adapters, controlsOn);
    await submitOrderToSuppliers(db, order.id, adapters, controlsOn);
    expect((await db.supplierOrder.findUniqueOrThrow({ where: { idempotencyKey: `${order.id}:legacy` } })).flaggedAt).not.toBeNull();
    expect(await db.orderEvent.count({ where: { orderId: order.id, type: "ATTENTION" } })).toBe(1);
    expect(supplier.submitted.size).toBe(1);
  });
});
