import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import Stripe from "stripe";
import { importFromSupplier } from "../automation/import";
import { submitOrderToSuppliers, SUPPLIER_RETRY_BASE_MS } from "../automation/fulfillment";
import { checkFulfillmentFunding } from "../automation/supplier-payments";
import { prepareCheckout } from "../payments/checkout";
import { createPendingOrder, markOrderPaid } from "../payments/orders";
import { MockSupplier } from "../supplier/mock/adapter";
import { mockCatalog } from "../supplier/mock/catalog";
import { printifyShippingMethod } from "../supplier/printify/adapter";
import type { ControlState } from "../commerce/controls";
import { SupplierError, type SupplierAdapter, type SupplierOrderRequest } from "../supplier/types";

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
const controlsOn: ControlState = { liveCheckoutEnabled: false, supplierOrdersEnabled: true, emergencyShutdown: false, dailySupplierSpendCapCents: 10_000_000, perOrderSupplierCapCents: 1_000_000 };

beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "FulfillmentAssignment","AutomationAlert","AutomationSettings","WebhookEvent","OrderEvent","SupplierOrder","SupplierReliability","OrderItem","Order","CartItem","Cart","SupplierVariant","SupplierListing","Variant","Product","Category","Supplier","ControlSettings","AuditLog","Refund" RESTART IDENTITY CASCADE`);
});

async function catalog() {
  const mock = new MockSupplier(mockCatalog(10));
  await importFromSupplier(db, mock, { pagesPerKeyword: 1, pageSize: 10 });
  const [x, y] = await db.variant.findMany({ where: { available: true, product: { published: true } }, take: 2, orderBy: { id: "asc" } });
  return { mock, x, y };
}

async function paid(lines: { variantId: string; quantity: number }[], email: string) {
  const prepared = await prepareCheckout(db, lines);
  const order = await createPendingOrder(db, prepared, email, `cs_${email}`);
  await markOrderPaid(db, { id: `cs_${email}`, payment_intent: null, customer_details: { email, address: {}, name: "" } } as unknown as Stripe.Checkout.Session);
  return order;
}

/** A second supplier that stocks the same variants at a higher cost, and fails its first order. */
async function secondSupplier(variantIds: string[]) {
  await db.automationSettings.upsert({ where: { id: "singleton" }, create: { id: "singleton", maxSpendPerOrderCents: 1_000_000, maxSupplierSpendPerDayCents: 10_000_000 }, update: {} });
  const s = await db.supplier.create({ data: { code: "mock2", name: "Mock 2", kind: "API", connectionStatus: "CONNECTED", enabled: true } });
  for (const vid of variantIds) {
    const v = await db.variant.findUniqueOrThrow({ where: { id: vid } });
    const listing = await db.supplierListing.create({ data: { supplierId: s.id, productId: v.productId, externalId: `P2-${vid}`, status: "PUBLISHED", costCents: 5000, shippingCents: 500 } });
    await db.supplierVariant.create({ data: { listingId: listing.id, variantId: vid, externalVariantId: `V2-${vid}`, costCents: 5000, stock: 5 } });
  }
  const calls: SupplierOrderRequest[] = [];
  let failNext = true;
  const adapter = {
    code: "mock2",
    createOrder: async (req: SupplierOrderRequest) => {
      calls.push(req);
      if (failNext) { failNext = false; throw new SupplierError("simulated failure", "mock2", true); }
      return { externalOrderId: `M2-${calls.length}`, costCents: 0, status: "SUBMITTED" as const };
    },
  } as unknown as SupplierAdapter;
  return { calls, adapter, failNextOff: () => { failNext = false; } };
}

const setStock = (variantId: string, supplierCode: string, stock: number) =>
  db.$executeRawUnsafe(`UPDATE "SupplierVariant" SET "stock"=${stock} WHERE "variantId"='${variantId}' AND "listingId" IN (SELECT l.id FROM "SupplierListing" l JOIN "Supplier" s ON s.id=l."supplierId" WHERE s.code='${supplierCode}')`);

describe("order lines stay with the supplier they were sent to", () => {
  it("a retry after partial submission does not send already-submitted lines to another supplier", async () => {
    const { mock, x, y } = await catalog();
    const m2 = await secondSupplier([x.id, y.id]);
    await setStock(x.id, "mock", 1); // mock has the last X; only mock2 has Y
    await setStock(y.id, "mock", 0);
    const order = await paid([{ variantId: x.id, quantity: 1 }, { variantId: y.id, quantity: 1 }], "split@example.com");
    const adapters = new Map<string, SupplierAdapter>([["mock", mock], ["mock2", m2.adapter]]);
    const t0 = new Date("2026-12-12T10:00:00Z");

    const first = await submitOrderToSuppliers(db, order.id, adapters, controlsOn, { now: t0 });
    expect(first.map((r) => `${r.supplierCode}:${r.outcome}`).sort()).toEqual(["mock2:FAILED", "mock:SUBMITTED"]);
    // mock's X stock is now 0, so routing alone would send X to mock2 on the retry.
    await submitOrderToSuppliers(db, order.id, adapters, controlsOn, { now: new Date(t0.getTime() + SUPPLIER_RETRY_BASE_MS + 1) });
    expect(m2.calls).toHaveLength(2);
    expect(m2.calls[1].items).toEqual([{ externalVariantId: `V2-${y.id}`, quantity: 1 }]);
    expect(mock.submitted.size).toBe(1);
    expect(await db.fulfillmentAssignment.count()).toBe(2);
  });

  it("lines are routed again only after the supplier cancels", async () => {
    const { mock, x } = await catalog();
    const m2 = await secondSupplier([x.id]);
    m2.failNextOff();
    await setStock(x.id, "mock", 1);
    const order = await paid([{ variantId: x.id, quantity: 1 }], "cancel@example.com");
    const adapters = new Map<string, SupplierAdapter>([["mock", mock], ["mock2", m2.adapter]]);
    await submitOrderToSuppliers(db, order.id, adapters, controlsOn);
    await submitOrderToSuppliers(db, order.id, adapters, controlsOn);
    expect(m2.calls).toHaveLength(0); // submitted to mock, so it stays there

    await db.supplierOrder.updateMany({ where: { orderId: order.id }, data: { status: "CANCELLED" } });
    await submitOrderToSuppliers(db, order.id, adapters, controlsOn);
    expect(m2.calls).toHaveLength(1);
    expect(m2.calls[0].items).toEqual([{ externalVariantId: `V2-${x.id}`, quantity: 1 }]);
  });
});

describe("wallet must cover a cart before the customer pays", () => {
  async function wallet(opts: { cents: number | null; checkedMinutesAgo?: number }) {
    await db.automationSettings.create({ data: { id: "singleton", autoPaySupplierOrders: true, supplierReserveCents: 2000, walletMaxAgeMinutes: 15 } });
    const { x } = await catalog();
    const checkedAt = opts.checkedMinutesAgo === undefined ? null : new Date(Date.now() - opts.checkedMinutesAgo * 60_000);
    const s = await db.supplier.update({ where: { code: "mock" }, data: { fundingType: "PREPAID_MANUAL_TOPUP", walletCents: opts.cents, walletCheckedAt: checkedAt } });
    return { x, supplierId: s.id, cart: [{ variantId: x.id, quantity: 1 }] };
  }
  const balance = (cents: number | Error) => async () => new Map<string, SupplierAdapter>([["mock", { code: "mock", getBalance: async () => { if (cents instanceof Error) throw cents; return { availableCents: cents }; } } as unknown as SupplierAdapter]]);

  it("a missing balance is never enough", async () => {
    const { cart } = await wallet({ cents: null });
    expect(await checkFulfillmentFunding(db, cart)).toMatchObject({ ok: false, reason: "missing" });
  });

  it("a stale balance is refreshed first; if the refresh fails, checkout waits", async () => {
    const { cart, supplierId } = await wallet({ cents: 1_000_000, checkedMinutesAgo: 60 });
    expect(await checkFulfillmentFunding(db, cart, { loadAdapters: balance(new Error("CJ down")) })).toMatchObject({ ok: false, reason: "stale" });
    expect(await checkFulfillmentFunding(db, cart, { loadAdapters: balance(1_000_000) })).toEqual({ ok: true });
    expect((await db.supplier.findUniqueOrThrow({ where: { id: supplierId } })).walletCheckedAt!.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it("counts unpaid supplier orders, pending checkouts and the reserve; a top-up reopens checkout", async () => {
    const { cart, supplierId } = await wallet({ cents: 10_000, checkedMinutesAgo: 1 });
    expect(await checkFulfillmentFunding(db, cart)).toEqual({ ok: true });
    const o = await db.order.create({ data: { number: "SM-W1", email: "a@b.c", status: "SUBMITTED_TO_SUPPLIER", subtotalCents: 1, totalCents: 1, shippingAddress: {} } as never });
    await db.supplierOrder.create({ data: { orderId: o.id, supplierId, idempotencyKey: `${o.id}:mock`, status: "SUBMITTED", paymentStatus: "UNPAID", costCents: 7_500 } });
    expect(await checkFulfillmentFunding(db, cart)).toMatchObject({ ok: false, reason: "short" });
    expect(await db.automationAlert.count({ where: { kind: "supplier_wallet_low" } })).toBe(1);
    await db.supplier.update({ where: { id: supplierId }, data: { walletCents: 50_000, walletCheckedAt: new Date() } });
    expect(await checkFulfillmentFunding(db, cart)).toEqual({ ok: true });
  });

  it("does not apply while automatic supplier payment is off", async () => {
    const { cart } = await wallet({ cents: null });
    await db.automationSettings.update({ where: { id: "singleton" }, data: { autoPaySupplierOrders: false } });
    expect(await checkFulfillmentFunding(db, cart)).toEqual({ ok: true });
  });
});

describe("Printify shipping method", () => {
  it("keeps the chosen method and refuses unknown ones instead of downgrading", () => {
    expect(printifyShippingMethod("Standard")).toBe(1);
    expect(printifyShippingMethod("2")).toBe(2);
    expect(printifyShippingMethod("Economy")).toBe(4);
    expect(() => printifyShippingMethod("Overnight")).toThrow(/no shipping method/);
  });
});
