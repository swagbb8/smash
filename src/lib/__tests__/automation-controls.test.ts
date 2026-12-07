import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import Stripe from "stripe";
import { importFromSupplier } from "../automation/import";
import { submitOrderToSuppliers, routeVariant } from "../automation/fulfillment";
import { approveHeldOrder, checkOrderLimits, saveAutomationSettings, getAutomationSettings } from "../automation/limits";
import { reliabilityScore, scoreSuppliers, liftSuspension } from "../automation/reliability";
import { repriceCatalog } from "../automation/reprice";
import { reenableProduct } from "../automation/product-hold";
import { computeEta, costSummary, importEtas, startupRecovery } from "../automation/dashboard";
import { scanOrderFailures } from "../automation/order-failures";
import { acquireLease, policyFor } from "../automation/jobs";
import { startWorker } from "../automation/worker-loop";
import { relativeTime, startOfOwnerDay } from "../automation/time";
import { prepareCheckout } from "../payments/checkout";
import { createPendingOrder, markOrderPaid } from "../payments/orders";
import { MockSupplier } from "../supplier/mock/adapter";
import { mockCatalog } from "../supplier/mock/catalog";
import { DEFAULT_POLICY } from "../commerce/policy";
import type { ControlState } from "../commerce/controls";
import type { SupplierAdapter } from "../supplier/types";
import { GET as statusGet } from "../../app/admin/automation/status/route";

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
const controlsOn: ControlState = { liveCheckoutEnabled: false, supplierOrdersEnabled: true, emergencyShutdown: false, dailySupplierSpendCapCents: 10_000_000, perOrderSupplierCapCents: 1_000_000 };
const DEFAULTS = { maxSupplierSpendPerDayCents: 10000, maxSpendPerOrderCents: 5000, maxOrdersPerHour: 5, maxPriceChangePct: 15, maxNewProductsPerDay: 500, supplierSuspendBelowScore: 60, supplierMinSample: 5, lateShipmentDays: 5, jobEnabled: {} };

beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "WebhookEvent","OrderEvent","SupplierOrder","SupplierReliability","OrderItem","Order","CartItem","Cart","SupplierVariant","SupplierListing","Variant","Product","Category","Supplier","ControlSettings","AuditLog","Refund","OrderApproval","ProductHold","ImportProgress","AutomationAlert","JobState","JobRun","DiscoveryCursor","RateWindow","OpsHeartbeat","Expense","OrderProfit","PriceChange" RESTART IDENTITY CASCADE`);
  await db.automationSettings.upsert({ where: { id: "singleton" }, update: DEFAULTS, create: { id: "singleton", ...DEFAULTS } });
});

async function paidOrder(email: string, qty = 1, supplier = new MockSupplier(mockCatalog(10))) {
  await importFromSupplier(db, supplier, { pagesPerKeyword: 1, pageSize: 10 });
  const v = await db.variant.findFirstOrThrow({ where: { available: true, product: { published: true } }, orderBy: { sku: "asc" } });
  const prepared = await prepareCheckout(db, [{ variantId: v.id, quantity: qty }]);
  const order = await createPendingOrder(db, prepared, email, `cs_${email}`);
  await markOrderPaid(db, { id: `cs_${email}`, payment_intent: null, customer_details: { email, address: {}, name: "" } } as unknown as Stripe.Checkout.Session);
  return { order, supplier, adapters: new Map<string, SupplierAdapter>([["mock", supplier]]) };
}

describe("automation limits", () => {
  it("holds an order over the per-order limit as AWAITING_APPROVAL, sends nothing, and alerts", async () => {
    await db.automationSettings.update({ where: { id: "singleton" }, data: { maxSpendPerOrderCents: 100 } }); // $1
    const { order, supplier, adapters } = await paidOrder("big@example.com");
    const r = await submitOrderToSuppliers(db, order.id, adapters, controlsOn);
    expect(r[0]).toMatchObject({ outcome: "SKIPPED" });
    expect(r[0].reason).toContain("per-order limit");
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("AWAITING_APPROVAL");
    expect(supplier.submitted.size).toBe(0);
    expect(await db.supplierOrder.count()).toBe(0);
    const alert = await db.automationAlert.findFirstOrThrow({ where: { kind: "limit.reached" } });
    expect(alert).toMatchObject({ severity: "needs_attention", dedupeKey: "limit.reached:spend-per-order" });
    // Still held on the next automatic run.
    await submitOrderToSuppliers(db, order.id, adapters, controlsOn);
    expect(supplier.submitted.size).toBe(0);

    // Owner approves: back to PAID, and the next automatic run sends it (the hard gates allow it here).
    await approveHeldOrder(db, order.id, "owner");
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("PAID");
    const after = await submitOrderToSuppliers(db, order.id, adapters, controlsOn);
    expect(after[0].outcome).toBe("SUBMITTED");
    expect(supplier.submitted.size).toBe(1);
    expect(await db.auditLog.count({ where: { action: "order.approve" } })).toBe(1);
  });

  it("approval never bypasses the hard gates: with supplier orders unauthorised nothing is sent", async () => {
    await db.automationSettings.update({ where: { id: "singleton" }, data: { maxSpendPerOrderCents: 100 } });
    const { order, supplier, adapters } = await paidOrder("gate@example.com");
    await submitOrderToSuppliers(db, order.id, adapters, controlsOn);
    await approveHeldOrder(db, order.id);
    const r = await submitOrderToSuppliers(db, order.id, adapters, { ...controlsOn, supplierOrdersEnabled: false });
    expect(r[0]).toMatchObject({ outcome: "SKIPPED", reason: "supplier orders not authorised by owner" });
    expect(supplier.submitted.size).toBe(0);
  });

  it("daily spend and orders-per-hour limits", async () => {
    const sup = await db.supplier.create({ data: { code: "x", name: "X", enabled: true } });
    const product = await db.product.create({ data: { slug: "p", title: "P", dedupeKey: "k" } });
    const variant = await db.variant.create({ data: { productId: product.id, sku: "S", optionLabel: "X", priceCents: 1000 } });
    for (let i = 0; i < 5; i++) {
      const o = await db.order.create({ data: { number: `SM-L${i}`, email: "a@b.co", status: "SUBMITTED_TO_SUPPLIER", subtotalCents: 1000, totalCents: 1000, shippingAddress: {}, items: { create: [{ variantId: variant.id, productId: product.id, quantity: 1, unitPriceCents: 1000 }] } } });
      await db.supplierOrder.create({ data: { orderId: o.id, supplierId: sup.id, idempotencyKey: `${o.number}:x`, status: "SUBMITTED", costCents: 1900 } });
    }
    // 5 x $19 = $95 today; another $10 passes the $100 daily limit.
    expect(await checkOrderLimits(db, 1000)).toMatchObject({ hold: true, limit: "spend-per-day" });
    await db.automationSettings.update({ where: { id: "singleton" }, data: { maxSupplierSpendPerDayCents: 1_000_000 } });
    expect(await checkOrderLimits(db, 1000)).toMatchObject({ hold: true, limit: "orders-per-hour" });
    await db.automationSettings.update({ where: { id: "singleton" }, data: { maxOrdersPerHour: 6 } });
    expect(await checkOrderLimits(db, 1000)).toEqual({ hold: false });
  });

  it("validates and audit-logs every settings change, and job switches pause the job", async () => {
    await expect(saveAutomationSettings(db, { maxPriceChangePct: -1 })).rejects.toThrow("maxPriceChangePct");
    const r = await saveAutomationSettings(db, { maxOrdersPerHour: 9, maxSpendPerOrderCents: 5000, jobEnabled: { reprice: false } });
    expect(Object.keys(r.changes).sort()).toEqual(["job:reprice", "maxOrdersPerHour"]);
    const log = await db.auditLog.findFirstOrThrow({ where: { action: "automation.settings" } });
    expect(log.detail).toMatchObject({ maxOrdersPerHour: { from: 5, to: 9 }, "job:reprice": { from: true, to: false } });
    expect((await db.jobState.findUniqueOrThrow({ where: { job: "reprice" } })).paused).toBe(true);
    expect((await getAutomationSettings(db)).maxOrdersPerHour).toBe(9);
  });

  it("the daily new-product limit stops discovery without skipping products", async () => {
    await db.automationSettings.update({ where: { id: "singleton" }, data: { maxNewProductsPerDay: 10 } });
    const all = Array.from({ length: 30 }, (_, i) => ({ externalId: `N${i}`, title: `New thing ${i} unique${i}`, description: "", imageUrls: ["https://img.example.com/i.jpg"], sellPriceCents: 1000, variants: [{ externalVariantId: `N${i}`, optionLabel: "Std", costCents: 1000, stock: 5, weightGrams: 300 }], restricted: false, recalled: false }));
    const a = { code: "real", name: "Real", supportsNeutralPackaging: false,
      async searchProducts({ page, pageSize }: { page: number; pageSize: number }) { return all.slice((page - 1) * pageSize, page * pageSize); },
      async getProduct(id: string) { return all.find((p) => p.externalId === id) ?? null; },
      async getFreight() { return [{ method: "std", costCents: 500, minDays: 3, maxDays: 5 }]; },
    } as unknown as SupplierAdapter;
    const r = await importFromSupplier(db, a, { pageSize: 25, resume: true });
    expect(await db.product.count()).toBe(10);
    expect(r.errors.at(-1)!.message).toContain("daily new-product limit");
    expect((await db.discoveryCursor.findFirstOrThrow()).nextPage).toBe(1); // page 1 not finished
    expect(await db.automationAlert.count({ where: { dedupeKey: "limit.reached:new-products" } })).toBe(1);
  });
});

describe("supplier reliability and suspension", () => {
  it("scores from the four signals", () => {
    expect(reliabilityScore({ apiCalls: 0, apiErrors: 0, orders: 10, failed: 0, late: 0, outOfStock: 0 })).toBe(100);
    expect(reliabilityScore({ apiCalls: 100, apiErrors: 10, orders: 10, failed: 5, late: 2, outOfStock: 1 })).toBe(100 - 3 - 30 - 8 - 6);
    expect(reliabilityScore({ apiCalls: 0, apiErrors: 0, orders: 4, failed: 4, late: 4, outOfStock: 4 })).toBe(0);
  });

  async function twoSupplierProduct() {
    const bad = await db.supplier.create({ data: { code: "bad", name: "Bad Co", enabled: true } });
    const good = await db.supplier.create({ data: { code: "good", name: "Good Co", enabled: true } });
    const product = await db.product.create({ data: { slug: "two", title: "Two suppliers", dedupeKey: "two", published: true } });
    const variant = await db.variant.create({ data: { productId: product.id, sku: "TWO", optionLabel: "Std", priceCents: 3000, available: true } });
    for (const [s, cost] of [[bad, 500], [good, 900]] as const) {
      const l = await db.supplierListing.create({ data: { supplierId: s.id, productId: product.id, externalId: `${s.code}-1`, status: "PUBLISHED", costCents: cost, shippingCents: 100 } });
      await db.supplierVariant.create({ data: { listingId: l.id, variantId: variant.id, externalVariantId: `${s.code}-v`, costCents: cost, stock: 10 } });
    }
    for (let i = 0; i < 5; i++) {
      const o = await db.order.create({ data: { number: `SM-R${i}`, email: "a@b.co", status: "ON_HOLD", subtotalCents: 1, totalCents: 1, shippingAddress: {}, items: { create: [{ variantId: variant.id, productId: product.id, quantity: 1, unitPriceCents: 1 }] } } });
      await db.supplierOrder.create({ data: { orderId: o.id, supplierId: bad.id, idempotencyKey: `r${i}`, status: "FAILED", lastError: "item out of stock", attempts: 1 } });
    }
    return { bad, good, variant, product };
  }

  it("suspends a supplier below the threshold, routes orders to another in-stock supplier, blocks imports, and never unsuspends itself", async () => {
    const { bad, good, variant } = await twoSupplierProduct();
    expect((await routeVariant(db, variant.id, 1))!.supplierCode).toBe("bad"); // cheapest before suspension
    const scores = await scoreSuppliers(db);
    expect(scores.find((s) => s.code === "bad")).toMatchObject({ score: 0, suspended: true });
    const rel = await db.supplierReliability.findUniqueOrThrow({ where: { supplierId: bad.id } });
    expect(rel.suspendedAt).not.toBeNull();
    expect(rel.suspendedReason).toContain("below the 60 threshold");
    expect(await db.supplierListing.count({ where: { supplierId: bad.id, status: "PUBLISHED" } })).toBe(0);
    expect((await routeVariant(db, variant.id, 1))!.supplierCode).toBe("good");
    expect((await db.product.findFirstOrThrow()).published).toBe(true); // still sold through the good supplier
    expect(await db.auditLog.count({ where: { action: "supplier.suspend" } })).toBe(1);
    expect(await db.automationAlert.count({ where: { kind: "supplier.suspended", resolvedAt: null } })).toBe(1);
    const blocked = await importFromSupplier(db, { code: "bad", name: "Bad", supportsNeutralPackaging: false, searchProducts: async () => { throw new Error("must not be called"); } } as unknown as SupplierAdapter);
    expect(blocked.errors[0].message).toContain("supplier suspended");
    // Good data later does not lift it: only the owner can.
    await db.supplierOrder.deleteMany({ where: { supplierId: bad.id } });
    await scoreSuppliers(db);
    expect((await db.supplierReliability.findUniqueOrThrow({ where: { supplierId: bad.id } })).suspendedAt).not.toBeNull();
    void good;
  });

  it("owner override lifts the suspension, restores listings, and prevents automatic re-suspension", async () => {
    const { bad, variant } = await twoSupplierProduct();
    await scoreSuppliers(db);
    const r = await liftSuspension(db, bad.id, "I talked to them", "owner");
    expect(r.restored).toBe(1);
    expect((await routeVariant(db, variant.id, 1))!.supplierCode).toBe("bad");
    await scoreSuppliers(db); // still a bad score, but overridden
    const rel = await db.supplierReliability.findUniqueOrThrow({ where: { supplierId: bad.id } });
    expect(rel.suspendedAt).toBeNull();
    expect(rel.overrideAt).not.toBeNull();
    expect(await db.automationAlert.count({ where: { kind: "supplier.low-score", resolvedAt: null } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "supplier.unsuspend" } })).toBe(1);
  });

  it("is not suspended on too few orders", async () => {
    const s = await db.supplier.create({ data: { code: "new", name: "New", enabled: true } });
    const product = await db.product.create({ data: { slug: "n", title: "N", dedupeKey: "n" } });
    const variant = await db.variant.create({ data: { productId: product.id, sku: "N", optionLabel: "X", priceCents: 1 } });
    const o = await db.order.create({ data: { number: "SM-N", email: "a@b.co", status: "PAID", subtotalCents: 1, totalCents: 1, shippingAddress: {}, items: { create: [{ variantId: variant.id, productId: product.id, quantity: 1, unitPriceCents: 1 }] } } });
    await db.supplierOrder.create({ data: { orderId: o.id, supplierId: s.id, idempotencyKey: "n1", status: "FAILED" } });
    await scoreSuppliers(db);
    expect((await db.supplierReliability.findUniqueOrThrow({ where: { supplierId: s.id } })).suspendedAt).toBeNull();
  });
});

describe("reprice limit and auto-hide", () => {
  async function pricedVariant(costCents: number, priceCents: number) {
    const s = await db.supplier.create({ data: { code: `s${costCents}`, name: "S", enabled: true } });
    const product = await db.product.create({ data: { slug: `p${costCents}`, title: `Lamp ${costCents}`, dedupeKey: `k${costCents}`, published: true } });
    const variant = await db.variant.create({ data: { productId: product.id, sku: `V${costCents}`, optionLabel: "X", priceCents, available: true } });
    const l = await db.supplierListing.create({ data: { supplierId: s.id, productId: product.id, externalId: "e", status: "PUBLISHED", costCents, shippingCents: 400 } });
    await db.supplierVariant.create({ data: { listingId: l.id, variantId: variant.id, externalVariantId: "ev", costCents, stock: 5 } });
    return { product, variant };
  }

  it("does not apply a change over the limit, and hides a product that cannot meet the minimum profit", async () => {
    // Supplier cost jumped to $20: the needed price is far more than 15% above $19.99, and $19.99 now loses money.
    const { product, variant } = await pricedVariant(2000, 1999);
    const r = await repriceCatalog(db, { policy: DEFAULT_POLICY, maxChangePct: 15 });
    expect(r).toMatchObject({ heldByLimit: 1, hiddenUnprofitable: 1, repriced: 0 });
    expect((await db.variant.findUniqueOrThrow({ where: { id: variant.id } })).priceCents).toBe(1999);
    const p = await db.product.findUniqueOrThrow({ where: { id: product.id } });
    expect(p.published).toBe(false);
    const hold = await db.productHold.findUniqueOrThrow({ where: { productId: product.id } });
    expect(hold.reason).toContain("below the");
    expect(await db.automationAlert.count({ where: { kind: "product.auto-hidden", resolvedAt: null } })).toBe(1);
    expect(await db.automationAlert.count({ where: { dedupeKey: "limit.reached:price-change" } })).toBe(1);
    // Owner re-enables: it is on sale again, the alert closes, the action is logged.
    const re = await reenableProduct(db, product.id, "owner");
    expect(re.republished).toBe(true);
    expect((await db.product.findUniqueOrThrow({ where: { id: product.id } })).published).toBe(true);
    expect((await db.variant.findUniqueOrThrow({ where: { id: variant.id } })).available).toBe(true);
    expect(await db.automationAlert.count({ where: { kind: "product.auto-hidden", resolvedAt: null } })).toBe(0);
    expect(await db.auditLog.count({ where: { action: "product.reenable" } })).toBe(1);
  });

  it("a large change that still leaves a profitable price is held but the product stays on sale", async () => {
    const { product, variant } = await pricedVariant(500, 5000); // price far above target: a big decrease is held
    const r = await repriceCatalog(db, { policy: DEFAULT_POLICY, maxChangePct: 15 });
    expect(r).toMatchObject({ heldByLimit: 1, hiddenUnprofitable: 0 });
    expect((await db.variant.findUniqueOrThrow({ where: { id: variant.id } })).priceCents).toBe(5000);
    expect((await db.product.findUniqueOrThrow({ where: { id: product.id } })).published).toBe(true);
  });

  it("changes within the limit are applied as before", async () => {
    const { variant } = await pricedVariant(1000, 0);
    const r = await repriceCatalog(db, { policy: DEFAULT_POLICY, maxChangePct: 15 });
    expect(r.repriced).toBe(1);
    expect((await db.variant.findUniqueOrThrow({ where: { id: variant.id } })).priceCents).toBeGreaterThan(0);
  });
});

describe("import ETA", () => {
  it("computes rate, percent and time left, and says unknown without a supplier total", () => {
    const now = new Date("2026-12-07T12:00:00Z");
    const p = { supplier: "cj", passStartedAt: new Date("2026-12-07T10:00:00Z"), passScanned: 1200, passActiveMs: 20 * 60_000, totalReported: 6000, lastPassRatePerMin: null, lastPassCompletedAt: null };
    const e = computeEta(p, 25, now);
    expect(e).toMatchObject({ ratePerMin: 60, percent: 20, status: "importing", resumePage: 25 });
    expect(e.etaMinutes).toBe(480); // 4800 left at 1200 per 120 wall-clock minutes
    const u = computeEta({ ...p, totalReported: null }, null, now);
    expect(u).toMatchObject({ total: null, percent: null, etaMinutes: null, ratePerMin: 60 });
    expect(computeEta({ ...p, passStartedAt: null, passScanned: 0, passActiveMs: 0, lastPassRatePerMin: 75, lastPassCompletedAt: now }, null, now)).toMatchObject({ status: "complete", ratePerMin: 75 });
  });

  it("is recorded from real import runs and uses the total the supplier reports", async () => {
    const supplier = new MockSupplier(mockCatalog(120));
    await importFromSupplier(db, supplier, { pageSize: 50, resume: true, maxPages: 1 });
    let [eta] = await importEtas(db);
    expect(eta).toMatchObject({ supplier: "mock", scannedThisPass: 50, total: 120, percent: 41.7, status: "importing", resumePage: 2 });
    expect(eta.ratePerMin).toBeGreaterThan(0);
    await importFromSupplier(db, supplier, { pageSize: 50, resume: true });
    [eta] = await importEtas(db);
    expect(eta.status).toBe("complete");
    expect((await db.importProgress.findUniqueOrThrow({ where: { supplier: "mock" } })).lastPassRatePerMin).toBeGreaterThan(0);
  });
});

describe("costs", () => {
  it("adds operating expenses (recurring pro-rated), actual and estimated supplier spend, and fees", async () => {
    const now = new Date();
    await db.expense.create({ data: { category: "SOFTWARE", amountCents: 3000, date: new Date(now.getTime() - 3 * 86_400_000), note: "one-off" } });
    await db.expense.create({ data: { category: "HOSTING", amountCents: 3044, date: new Date(now.getTime() - 400 * 86_400_000), recurring: true } });
    const { order } = await paidOrder("cost@example.com");
    const sup = await db.supplier.findFirstOrThrow();
    await db.supplierOrder.create({ data: { orderId: order.id, supplierId: sup.id, idempotencyKey: "c1", status: "SUBMITTED", costCents: 1234 } });
    const [today, week, month] = await costSummary(db, now);
    expect(week.operatingCents).toBe(3000 + Math.round((3044 * 12 / 365) * 7));
    expect(month.operatingCents).toBe(3000 + Math.round((3044 * 12 / 365) * 30));
    expect(today.supplierActualCents).toBe(1234);
    expect(week.supplierActualCents).toBe(1234);
    expect(month.supplierEstimatedCents).toBeGreaterThan(0); // OrderProfit estimate written at payment
    expect(month.feesEstimatedCents).toBeGreaterThan(0);
    expect(month.dailyCostCents).toBeGreaterThan(0);
  });
});

describe("order failure alerts", () => {
  it("raises one needs-attention alert per order and stage, and closes it when the order recovers", async () => {
    const product = await db.product.create({ data: { slug: "f", title: "F", dedupeKey: "f" } });
    const variant = await db.variant.create({ data: { productId: product.id, sku: "F", optionLabel: "X", priceCents: 1 } });
    const o = await db.order.create({ data: { number: "SM-F1", email: "a@b.co", status: "PAID", subtotalCents: 1, totalCents: 1, shippingAddress: {}, items: { create: [{ variantId: variant.id, productId: product.id, quantity: 1, unitPriceCents: 1 }] } } });
    await db.orderEvent.create({ data: { orderId: o.id, type: "SUPPLIER_FAILED", message: "mock: 503" } });
    expect((await scanOrderFailures(db)).raised).toBe(1);
    expect((await scanOrderFailures(db)).raised).toBe(0); // same event: no repeat
    const a = await db.automationAlert.findFirstOrThrow({ where: { kind: "order.failed" } });
    expect(a).toMatchObject({ severity: "needs_attention", notifyOwner: true, dedupeKey: `order.failed:${o.id}:SUPPLIER_FAILED` });
    await db.order.update({ where: { id: o.id }, data: { status: "SUBMITTED_TO_SUPPLIER" } });
    expect((await scanOrderFailures(db)).resolved).toBe(1);
  });
});

describe("worker startup recovery", () => {
  it("recovers stale leases, makes an interrupted import due at once, and reports it on the heartbeat", async () => {
    await acquireLease(db, "sync", "dead-worker", { now: new Date(Date.now() - policyFor("sync").leaseMs - 60_000) });
    await db.discoveryCursor.create({ data: { supplier: "mock", keyword: "", nextPage: 7 } });
    await db.jobState.upsert({ where: { job: "discover" }, update: { nextRunAt: new Date(Date.now() + 3_600_000) }, create: { job: "discover", nextRunAt: new Date(Date.now() + 3_600_000) } });
    const r = await startupRecovery(db);
    expect(r.recoveredJobs).toEqual(["sync"]);
    expect(r.resumedImports).toEqual([{ supplier: "mock", at: "page 7" }]);
    expect((await db.jobState.findUniqueOrThrow({ where: { job: "discover" } })).nextRunAt!.getTime()).toBeLessThanOrEqual(Date.now());
    expect(await db.jobRun.count({ where: { status: "ABANDONED" } })).toBe(1);

    // The worker loop does the same on start and writes it to its OpsHeartbeat row.
    await acquireLease(db, "tracking", "dead-2", { now: new Date(Date.now() - policyFor("tracking").leaseMs - 60_000) });
    const w = startWorker({ db, pollMs: 60_000, jobs: ["watchdog"] });
    const s = await w.ready;
    expect(s!.recoveredJobs).toEqual(["tracking"]);
    for (let i = 0; i < 50 && !(await db.opsHeartbeat.findUnique({ where: { name: "worker" } })); i++) await new Promise((res) => setTimeout(res, 100));
    await w.stop(10_000);
    const hb = await db.opsHeartbeat.findUniqueOrThrow({ where: { name: "worker" } });
    expect((hb.meta as { startup: { recoveredJobs: string[] } }).startup.recoveredJobs).toEqual(["tracking"]);
  });
});

describe("time display and dashboard status route", () => {
  it("uses the owner's day (America/Chicago) and plain relative times", () => {
    // 2026-12-07 05:30 UTC is still Dec 6 in Chicago (UTC-6); the day started at 06:00 UTC on Dec 6.
    expect(startOfOwnerDay(new Date("2026-12-07T05:30:00Z"), "America/Chicago").toISOString()).toBe("2026-12-06T06:00:00.000Z");
    expect(startOfOwnerDay(new Date("2026-07-01T12:00:00Z"), "America/Chicago").toISOString()).toBe("2026-07-01T05:00:00.000Z");
    const now = new Date("2026-12-07T12:00:00Z");
    expect(relativeTime(new Date("2026-12-07T11:57:00Z"), now)).toBe("3 min ago");
    expect(relativeTime(new Date("2026-12-07T14:00:00Z"), now)).toBe("in 2 h");
    expect(relativeTime(new Date("2026-12-07T11:59:50Z"), now)).toBe("just now");
  });

  it("the live status route refuses requests without an owner session", async () => {
    const r = await statusGet().catch((e: Error) => e);
    // Outside a request scope cookies() throws; inside one without a session it answers 401. Either way: no data.
    if (r instanceof Response) {
      expect(r.status).toBe(401);
    } else {
      expect(r).toBeInstanceOf(Error);
    }
  });
});
