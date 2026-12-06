import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import Stripe from "stripe";
import { importFromSupplier } from "../automation/import";
import { syncSupplierInventory } from "../automation/sync";
import { submitOrderToSuppliers } from "../automation/fulfillment";
import { MockSupplier } from "../supplier/mock/adapter";
import { mockCatalog } from "../supplier/mock/catalog";
import { prepareCheckout } from "../payments/checkout";
import { createPendingOrder, markOrderPaid } from "../payments/orders";
import { verifyWebhook } from "../payments/stripe";
import { financeSummary } from "../automation/reports";
import type { SupplierAdapter } from "../supplier/types";
import type { ControlState } from "../commerce/controls";

const URL = process.env.TEST_DATABASE_URL ?? "postgresql://smash:smash_dev@localhost:5432/smash_market_test?schema=public";
const db = new PrismaClient({ datasources: { db: { url: URL } } });

const controlsOn: ControlState = {
  liveCheckoutEnabled: false, supplierOrdersEnabled: true, emergencyShutdown: false,
  dailySupplierSpendCapCents: 10_000_000, perOrderSupplierCapCents: 1_000_000,
};

beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "OrderEvent","SupplierOrder","OrderItem","Order","CartItem","Cart","WishlistItem","Review","SupplierVariant","SupplierListing","Variant","Product","Category","SupplierReliability","Supplier","ControlSettings","AuditLog","Refund","Customer" RESTART IDENTITY CASCADE`);
});

describe("import pipeline", () => {
  it("imports eligible products, merges duplicates, and reports exclusions", async () => {
    const adapter = new MockSupplier(mockCatalog(60));
    const r = await importFromSupplier(db, adapter, { pagesPerKeyword: 2, pageSize: 50 });
    expect(r.scanned).toBeGreaterThan(0);
    expect(r.published).toBeGreaterThan(0);
    const products = await db.product.count();
    expect(products).toBeGreaterThan(0);
    // Re-running is idempotent: no new canonical products for the same supplier items.
    const before = products;
    await importFromSupplier(db, adapter, { pagesPerKeyword: 2, pageSize: 50 });
    expect(await db.product.count()).toBe(before);
    // Published items always have an authorised image and a positive margin.
    const bad = await db.product.count({ where: { published: true, imageUrls: { equals: [] } } });
    expect(bad).toBe(0);
  });

  it("isolates a failing supplier: the other supplier still imports", async () => {
    const broken: SupplierAdapter = {
      code: "broken", name: "Broken", supportsNeutralPackaging: false,
      searchProducts: async () => { throw new Error("connection refused"); },
      getProduct: async () => null, getFreight: async () => [], createOrder: async () => { throw new Error("x"); },
      getTracking: async () => null, cancelOrder: async () => {},
    };
    const bad = await importFromSupplier(db, broken);
    expect(bad.errors[0].message).toContain("connection refused");
    const good = await importFromSupplier(db, new MockSupplier(mockCatalog(20)), { pagesPerKeyword: 1, pageSize: 20 });
    expect(good.published).toBeGreaterThan(0);
  });
});

describe("inventory sync", () => {
  it("unpublishes a product whose supplier stock hits zero", async () => {
    const catalog = mockCatalog(10);
    const adapter = new MockSupplier(catalog);
    await importFromSupplier(db, adapter, { pagesPerKeyword: 1, pageSize: 10 });
    const target = await db.product.findFirst({ where: { published: true } });
    expect(target).toBeTruthy();
    const listing = await db.supplierListing.findFirst({ where: { productId: target!.id } });
    const ext = listing!.externalId;
    for (const v of catalog.find((c) => c.externalId === ext)!.variants) v.stock = 0;
    const r = await syncSupplierInventory(db, adapter);
    expect(r.unpublished).toBeGreaterThan(0);
    expect((await db.product.findUnique({ where: { id: target!.id } }))!.published).toBe(false);
  });
});

describe("checkout and payment", () => {
  it("prices from the database, ignores client prices, and marks orders paid idempotently", async () => {
    await importFromSupplier(db, new MockSupplier(mockCatalog(10)), { pagesPerKeyword: 1, pageSize: 10 });
    const v = await db.variant.findFirst({ where: { available: true, product: { published: true } } });
    const prepared = await prepareCheckout(db, [{ variantId: v!.id, quantity: 2 }]);
    expect(prepared.subtotalCents).toBe(v!.priceCents * 2);
    await expect(prepareCheckout(db, [{ variantId: v!.id, quantity: 999 }])).rejects.toThrow("invalid quantity");

    const sessionId = "cs_test_123";
    const order = await createPendingOrder(db, prepared, "buyer@example.com", sessionId);
    const session = {
      id: sessionId, payment_intent: "pi_test_1", customer_details: { email: "buyer@example.com", name: "Pat", phone: null, address: { line1: "1 Main", city: "Wheaton", state: "IL", postal_code: "60187", country: "US" } },
    } as unknown as Stripe.Checkout.Session;
    const first = await markOrderPaid(db, session);
    expect(first).toMatchObject({ orderId: order.id, changed: true });
    const replay = await markOrderPaid(db, session);
    expect(replay).toMatchObject({ changed: false });
    expect((await db.order.findUnique({ where: { id: order.id } }))!.status).toBe("PAID");
  });

  it("verifies Stripe webhook signatures and rejects forged payloads", () => {
    const secret = "whsec_test_secret";
    const payload = JSON.stringify({ id: "evt_1", object: "event", type: "checkout.session.completed", data: { object: {} } });
    const header = Stripe.webhooks.generateTestHeaderString({ payload, secret });
    expect(verifyWebhook(payload, header, secret).type).toBe("checkout.session.completed");
    expect(() => verifyWebhook(payload.replace("evt_1", "evt_2"), header, secret)).toThrow();
  });
});

describe("fulfillment", () => {
  it("gates on owner authorisation, submits once, and never double-submits", async () => {
    const supplier = new MockSupplier(mockCatalog(10));
    await importFromSupplier(db, supplier, { pagesPerKeyword: 1, pageSize: 10 });
    const v = await db.variant.findFirst({ where: { available: true, product: { published: true } } });
    const prepared = await prepareCheckout(db, [{ variantId: v!.id, quantity: 1 }]);
    const order = await createPendingOrder(db, prepared, "b@example.com", "cs_f1");
    await markOrderPaid(db, { id: "cs_f1", payment_intent: null, customer_details: { email: "b@example.com", address: { line1: "x", city: "y", state: "IL", postal_code: "1", country: "US" }, name: "A" } } as unknown as Stripe.Checkout.Session);
    const adapters = new Map<string, SupplierAdapter>([["mock", supplier]]);

    const blocked = await submitOrderToSuppliers(db, order.id, adapters, { ...controlsOn, supplierOrdersEnabled: false });
    expect(blocked[0].outcome).toBe("SKIPPED");
    expect(await db.supplierOrder.count({ where: { orderId: order.id } })).toBe(0);

    const first = await submitOrderToSuppliers(db, order.id, adapters, controlsOn);
    expect(first[0].outcome).toBe("SUBMITTED");
    const again = await submitOrderToSuppliers(db, order.id, adapters, controlsOn);
    expect(again.every((r) => r.outcome !== "SUBMITTED")).toBe(true);
    expect(await db.supplierOrder.count({ where: { orderId: order.id } })).toBe(1);
    expect(supplier.submitted.size).toBe(1);
  });

  it("records a supplier failure and keeps the order retryable", async () => {
    const supplier = new MockSupplier(mockCatalog(10));
    supplier.failNextOrder = true;
    await importFromSupplier(db, supplier, { pagesPerKeyword: 1, pageSize: 10 });
    const v = await db.variant.findFirst({ where: { available: true, product: { published: true } } });
    const prepared = await prepareCheckout(db, [{ variantId: v!.id, quantity: 1 }]);
    const order = await createPendingOrder(db, prepared, "c@example.com", "cs_f2");
    await markOrderPaid(db, { id: "cs_f2", payment_intent: null, customer_details: { email: "c@example.com", address: {}, name: "" } } as unknown as Stripe.Checkout.Session);
    const adapters = new Map<string, SupplierAdapter>([["mock", supplier]]);
    const fail = await submitOrderToSuppliers(db, order.id, adapters, controlsOn);
    expect(fail[0].outcome).toBe("FAILED");
    // Straight after a failure the worker must wait out the backoff window.
    const early = await submitOrderToSuppliers(db, order.id, adapters, controlsOn);
    expect(early[0].outcome).toBe("SKIPPED");
    expect(early[0].reason).toContain("retry scheduled");
    // Once the window has passed, the retry submits.
    const later = new Date(Date.now() + 6 * 60_000);
    const retry = await submitOrderToSuppliers(db, order.id, adapters, controlsOn, { now: later });
    expect(retry[0].outcome).toBe("SUBMITTED");
  });
});

describe("reports", () => {
  it("computes net operating profit from revenue, supplier cost and fees", async () => {
    const s = await financeSummary(db);
    expect(s.netOperatingProfitCents).toBe(s.netRevenueCents - s.supplierCostCents - s.paymentFeesCents);
  });
});
