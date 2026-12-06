import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { DEFAULT_POLICY } from "../commerce/policy";
import { actualOrderProfit, estimateOrderProfit, loadOrderEconomics, recordEstimatedProfit, recordStripeFee, summarizeEconomics } from "../finance/profit";
import { buildMonthlyPnl, expensesForMonth, loadMonthlyPnl, type PnlExpense } from "../finance/pnl";
import { csvCell, pnlToCsv, toCsv } from "../finance/csv";
import { parseExpenseForm, addExpense, listExpenses } from "../finance/expenses";
import { compareSupplierListings, loadSupplierComparisons, type ComparableListing } from "../commerce/supplier-compare";
import { markOrderPaid } from "../payments/orders";
import type Stripe from "stripe";

// The route checks the admin session first. The test controls that check directly.
const guard = vi.hoisted(() => ({ requireAdmin: vi.fn(async () => {}) }));
vi.mock("@/lib/admin/auth", () => ({ requireAdmin: guard.requireAdmin }));

const db = new PrismaClient();
const TRUNCATE = `TRUNCATE "OrderProfit","PriceChange","Expense","Refund","OrderEvent","SupplierOrder","OrderItem","Order","SupplierVariant","SupplierListing","Variant","Product","Supplier","SupplierReliability","AuditLog","PricingPolicy" RESTART IDENTITY CASCADE`;
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$executeRawUnsafe(TRUNCATE); await db.$disconnect(); });
beforeEach(async () => { await db.$executeRawUnsafe(TRUNCATE); });

const row = (cells: (string | number)[]) => cells.map(csvCell).join(",");
const cand = (over: Partial<ComparableListing>): ComparableListing => ({
  supplierCode: "s", supplierName: "S", supplierEnabled: true, listingStatus: "PUBLISHED",
  costCents: 800, shippingCents: 100, deliveryDaysMax: 10, reliabilityScore: 0.8, inStockUnits: 5, ...over,
});

// ---------- estimate versus actual ----------

describe("estimated and actual profit stay separate", () => {
  it("keeps the estimate fixed while the actual moves with booked cost and Stripe's fee", () => {
    const estimate = estimateOrderProfit({ revenueCents: 3098, productCostCents: 1000, shippingCents: 500, routed: true, policy: DEFAULT_POLICY });
    // 3098 - 1000 - 500 - (round(89.842) + 30) - 0 = 1478
    expect(estimate.paymentFeeCents).toBe(120);
    expect(estimate.profitCents).toBe(1478);

    const actual = actualOrderProfit({
      revenueCents: 3098, refundedCents: 0,
      supplierOrders: [{ status: "CONFIRMED", costCents: 1650, shippingCents: 500 }],
      stripeFeeCents: 111, estimatedFeeCents: estimate.paymentFeeCents,
    });
    expect(actual).toMatchObject({ booked: true, productCostCents: 1150, shippingPaidCents: 500, paymentFeeSource: "STRIPE", profitCents: 1337 });
    // The estimate object is untouched by the actual calculation.
    expect(estimate.profitCents).toBe(1478);
  });

  it("uses the estimated fee and labels it when Stripe has not supplied one", () => {
    const actual = actualOrderProfit({ revenueCents: 5000, refundedCents: 0, supplierOrders: [{ status: "SUBMITTED", costCents: 2000, shippingCents: 300 }], stripeFeeCents: null, estimatedFeeCents: 175 });
    expect(actual.paymentFeeSource).toBe("ESTIMATED");
    expect(actual.profitCents).toBe(5000 - 2000 - 175);
  });

  it("reports no actual profit until a live supplier cost is booked, ignoring failed attempts", () => {
    const unbooked = actualOrderProfit({ revenueCents: 5000, refundedCents: 0, supplierOrders: [{ status: "FAILED", costCents: 2000, shippingCents: 0 }], stripeFeeCents: null, estimatedFeeCents: 175 });
    expect(unbooked).toMatchObject({ booked: false, profitCents: null, supplierCostCents: 0 });
  });

  it("has no estimate when an order could not be routed at the time of sale", () => {
    expect(estimateOrderProfit({ revenueCents: 2000, productCostCents: 0, shippingCents: 0, routed: false, policy: DEFAULT_POLICY }).profitCents).toBeNull();
  });

  it("summarises both totals separately and shows the difference on its own line", () => {
    const rows = [
      {
        orderId: "o1", number: "SM-1", createdAt: new Date("2026-11-03T12:00:00Z"), status: "PAID",
        actual: actualOrderProfit({ revenueCents: 3098, refundedCents: 0, supplierOrders: [{ status: "CONFIRMED", costCents: 1650, shippingCents: 500 }], stripeFeeCents: 111, estimatedFeeCents: 120 }),
        estimate: estimateOrderProfit({ revenueCents: 3098, productCostCents: 1000, shippingCents: 500, routed: true, policy: DEFAULT_POLICY }),
      },
      {
        orderId: "o2", number: "SM-2", createdAt: new Date("2026-11-04T12:00:00Z"), status: "PAID",
        actual: actualOrderProfit({ revenueCents: 2000, refundedCents: 0, supplierOrders: [], stripeFeeCents: null, estimatedFeeCents: 88 }),
        estimate: null,
      },
    ];
    const s = summarizeEconomics(rows);
    expect(s.actual).toMatchObject({ orders: 1, profitCents: 1337, paymentFeeEstimatedCents: 0 });
    expect(s.estimated).toMatchObject({ orders: 1, profitCents: 1478 });
    expect(s.awaitingSupplierCost).toEqual({ orders: 1, revenueCents: 2000 });
    expect(s.missingEstimate).toBe(1);
    expect(s.sameOrderDifferenceCents).toBe(1337 - 1478);
  });
});

describe("database: estimate at sale, Stripe fee, and the same-order comparison", () => {
  it("stores the estimate when payment is confirmed and never rewrites it", async () => {
    const { order, variantId, productId } = await seedOrder({ total: 3098, createdAt: new Date("2026-11-03T12:00:00Z"), status: "PENDING_PAYMENT", sessionId: "cs_fin_1" });
    const listingCost = await seedListing(productId, { cost: 1000, shipping: 500 }, variantId);
    const paid = await markOrderPaid(db, {
      id: "cs_fin_1", payment_intent: "pi_fin_1",
      customer_details: { email: "buyer@example.com", name: "Pat", phone: null, address: { line1: "1 Main", city: "Wheaton", state: "IL", postal_code: "60187", country: "US" } },
    } as unknown as Stripe.Checkout.Session);
    expect(paid).toMatchObject({ changed: true });
    const first = await db.orderProfit.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(first.estProfitCents).toBe(1478);

    // Supplier price moves after the sale. The stored estimate must not change.
    await db.supplierVariant.update({ where: { id: listingCost.svId }, data: { costCents: 9999 } });
    const again = await recordEstimatedProfit(db, order.id, DEFAULT_POLICY);
    expect(again.estProfitCents).toBe(1478);
    expect(again.id).toBe(first.id);
    expect((await db.orderProfit.findUniqueOrThrow({ where: { orderId: order.id } })).estProfitCents).toBe(1478);
  });

  it("records the Stripe fee only when a balance transaction with a fee is supplied", async () => {
    const { order, variantId, productId } = await seedOrder({ total: 3098, createdAt: new Date("2026-11-03T12:00:00Z"), paymentIntent: "pi_test_1" });
    await seedListing(productId, { cost: 1000, shipping: 500 }, variantId);
    await seedBooked(order.id, { cost: 1650, shipping: 500 });
    await recordEstimatedProfit(db, order.id, DEFAULT_POLICY);

    expect(await recordStripeFee(db, "pi_test_1", "txn_bare_id_only")).toBe("NOT_SUPPLIED");
    expect((await db.orderProfit.findUniqueOrThrow({ where: { orderId: order.id } })).stripeFeeCents).toBeNull();

    expect(await recordStripeFee(db, "pi_test_1", { id: "txn_1", fee: 111 })).toBe("RECORDED");
    const economics = await loadOrderEconomics(db);
    expect(economics[0].actual).toMatchObject({ paymentFeeSource: "STRIPE", paymentFeeCents: 111, profitCents: 1337 });
    expect(economics[0].estimate?.profitCents).toBe(1478);
    expect(summarizeEconomics(economics).sameOrderDifferenceCents).toBe(-141);
  });
});

// ---------- monthly P&L and expense reconciliation ----------

/**
 * November and December 2026 (UTC), built so every figure can be checked by hand:
 *   Nov booked orders: A 10000 (product 2600, freight 400, fee 320 est.), B 5000 (product 1300, freight 200, fee 175 est.)
 *   Nov cancelled order C and unbooked paid order D (3000) are left out of revenue and costs.
 *   Dec booked order E 4000 (product 900, freight 100, fee 146 est.)
 *   Refunds: Nov 2000 (order A), Dec 1000 (order E)
 *   Expenses: Nov advertising 1500, Nov packaging 3000, September other 999, recurring software 2000 from Oct onward, Dec hosting 1500
 */
async function seedPnl() {
  const a = await seedOrder({ number: "A", total: 10000, createdAt: new Date("2026-11-03T12:00:00Z"), status: "SUBMITTED_TO_SUPPLIER" });
  await seedBooked(a.order.id, { cost: 3000, shipping: 400 });
  const b = await seedOrder({ number: "B", total: 5000, createdAt: new Date("2026-11-20T12:00:00Z"), status: "DELIVERED" });
  await seedBooked(b.order.id, { cost: 1500, shipping: 200 });
  const c = await seedOrder({ number: "C", total: 8000, createdAt: new Date("2026-11-25T12:00:00Z"), status: "CANCELLED" });
  await seedBooked(c.order.id, { cost: 4000, shipping: 0 });
  await seedOrder({ number: "D", total: 3000, createdAt: new Date("2026-11-27T12:00:00Z"), status: "PAID" });
  const e = await seedOrder({ number: "E", total: 4000, createdAt: new Date("2026-12-02T12:00:00Z"), status: "SHIPPED" });
  await seedBooked(e.order.id, { cost: 1000, shipping: 100 });

  await db.refund.create({ data: { orderId: a.order.id, amountCents: 2000, createdAt: new Date("2026-11-15T12:00:00Z") } });
  await db.refund.create({ data: { orderId: e.order.id, amountCents: 1000, createdAt: new Date("2026-12-03T12:00:00Z") } });

  await db.expense.createMany({
    data: [
      { category: "ADVERTISING", amountCents: 1500, date: new Date("2026-11-05T00:00:00Z"), note: "ads", recurring: false },
      { category: "PACKAGING", amountCents: 3000, date: new Date("2026-11-12T00:00:00Z"), note: "boxes, tape", recurring: false },
      { category: "OTHER", amountCents: 999, date: new Date("2026-09-15T00:00:00Z"), note: "", recurring: false },
      { category: "SOFTWARE", amountCents: 2000, date: new Date("2026-10-01T00:00:00Z"), note: "monthly tool", recurring: true },
      { category: "HOSTING", amountCents: 1500, date: new Date("2026-12-01T00:00:00Z"), note: "", recurring: false },
    ],
  });
}

describe("monthly P&L reconciles to a hand-calculated month", () => {
  it("matches November 2026 and December 2026 line by line", async () => {
    await seedPnl();
    const rows = await loadMonthlyPnl(db, new Date("2026-12-06T00:00:00Z"));
    expect(rows.map((r) => r.month)).toEqual(["2026-09", "2026-10", "2026-11", "2026-12"]);

    const nov = rows.find((r) => r.month === "2026-11")!;
    expect(nov).toMatchObject({
      bookedOrders: 2,
      revenueCents: 15000,
      refundsCents: 2000,
      productCostCents: 3900,
      shippingPaidCents: 600,
      paymentFeesCents: 495,
      paymentFeesEstimatedCents: 495,
      grossMarginCents: 10005,
      expensesCents: 6500,
      netProfitCents: 1505,
      awaitingSupplierCostOrders: 1,
      awaitingSupplierCostRevenueCents: 3000,
    });

    const dec = rows.find((r) => r.month === "2026-12")!;
    expect(dec).toMatchObject({
      bookedOrders: 1,
      revenueCents: 4000,
      refundsCents: 1000,
      productCostCents: 900,
      shippingPaidCents: 100,
      paymentFeesCents: 146,
      grossMarginCents: 2854,
      expensesCents: 3500,
      netProfitCents: -1646,
    });
  });

  it("carries recurring expenses into months with no orders and keeps one-off expenses in their own month", async () => {
    await seedPnl();
    const rows = await loadMonthlyPnl(db, new Date("2026-12-06T00:00:00Z"));
    expect(rows.find((r) => r.month === "2026-10")).toMatchObject({ bookedOrders: 0, expensesCents: 2000, netProfitCents: -2000 });
    expect(rows.find((r) => r.month === "2026-09")).toMatchObject({ expensesCents: 999, netProfitCents: -999 });
  });

  it("uses Stripe's fee where supplied and says how much of the fee is still estimated", async () => {
    const { order } = await seedOrder({ number: "S", total: 5000, createdAt: new Date("2026-11-20T12:00:00Z"), paymentIntent: "pi_s" });
    await seedBooked(order.id, { cost: 1500, shipping: 200 });
    await recordEstimatedProfit(db, order.id, DEFAULT_POLICY);
    await recordStripeFee(db, "pi_s", { id: "txn_s", fee: 160 });
    const nov = (await loadMonthlyPnl(db, new Date("2026-11-30T00:00:00Z"))).find((r) => r.month === "2026-11")!;
    expect(nov.paymentFeesCents).toBe(160);
    expect(nov.paymentFeesEstimatedCents).toBe(0);
  });

  it("works out expenses for a month directly, including recurring carry-forward", () => {
    const expenses: PnlExpense[] = [
      { date: new Date("2026-10-01T00:00:00Z"), amountCents: 2000, recurring: true },
      { date: new Date("2026-11-05T00:00:00Z"), amountCents: 1500, recurring: false },
      { date: new Date("2026-11-30T00:00:00Z"), amountCents: 700, recurring: false },
      { date: new Date("2026-12-01T00:00:00Z"), amountCents: 400, recurring: false },
    ];
    expect(expensesForMonth(expenses, "2026-10")).toBe(2000);
    expect(expensesForMonth(expenses, "2026-11")).toBe(2000 + 1500 + 700);
    expect(expensesForMonth(expenses, "2026-12")).toBe(2000 + 400);
  });

  it("returns no rows when there is no activity at all", () => {
    expect(buildMonthlyPnl({ orders: [], refunds: [], expenses: [] })).toEqual([]);
  });
});

describe("expense entry", () => {
  it("turns dollars into cents and refuses bad input with every reason", () => {
    expect(parseExpenseForm({ category: "SOFTWARE", amount: "12.50", date: "2026-11-15", note: "x", recurring: true })).toEqual({
      ok: true, value: { category: "SOFTWARE", amountCents: 1250, date: "2026-11-15", note: "x", recurring: true },
    });
    const bad = parseExpenseForm({ category: "NOPE", amount: "1.234", date: "2026-02-30", note: "n".repeat(201) });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors).toHaveLength(4);
    expect(parseExpenseForm({ category: "OTHER", amount: "0", date: "2026-01-01" }).ok).toBe(false);
  });

  it("saves and lists expenses", async () => {
    const parsed = parseExpenseForm({ category: "ADVERTISING", amount: "25", date: "2026-11-02", note: "boost" });
    if (!parsed.ok) throw new Error("fixture invalid");
    await addExpense(db, parsed.value);
    const [saved] = await listExpenses(db);
    expect(saved).toMatchObject({ category: "ADVERTISING", amountCents: 2500, note: "boost", recurring: false });
    expect(saved.date.toISOString()).toBe("2026-11-02T00:00:00.000Z");
  });
});

// ---------- CSV ----------

describe("CSV output", () => {
  it("quotes commas, doubles quotes and quotes line breaks", () => {
    expect(csvCell("Smith, J")).toBe('"Smith, J"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("line one\nline two")).toBe('"line one\nline two"');
    expect(csvCell('a, "b"')).toBe('"a, ""b"""');
    expect(csvCell("plain")).toBe("plain");
  });

  it("neutralises formula-like text but leaves numbers, including negatives, unchanged", () => {
    expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
    expect(csvCell("=1+1")).toBe("'=1+1");
    expect(csvCell("-42.10")).toBe("-42.10");
    expect(csvCell(-12.5)).toBe("-12.5");
  });

  it("joins rows with CRLF and keeps escaped commas inside one field", () => {
    expect(toCsv([["a", "b,c"], [1, "x"]])).toBe('a,"b,c"\r\n1,x\r\n');
  });

  it("exports the P&L with two-decimal dollars and a header", () => {
    const csv = pnlToCsv(buildMonthlyPnl({
      orders: [{ createdAt: new Date("2026-11-03T00:00:00Z"), booked: true, revenueCents: 15000, productCostCents: 3900, shippingCents: 600, paymentFeeCents: 495, paymentFeeEstimated: true }],
      refunds: [{ createdAt: new Date("2026-11-15T00:00:00Z"), amountCents: 2000 }],
      expenses: [{ date: new Date("2026-11-05T00:00:00Z"), amountCents: 6500, recurring: false }],
    }));
    const lines = csv.trimEnd().split("\r\n");
    expect(lines[0]).toMatch(/^month,booked_orders,revenue,/);
    expect(lines[1]).toBe(row(["2026-11", 1, "150.00", "20.00", "39.00", "6.00", "4.95", "4.95", "100.05", "65.00", "15.05", 0, "0.00"]));
  });
});

// ---------- supplier comparison ----------

describe("supplier comparison (pure)", () => {
  it("picks the cheapest eligible supplier and ignores an ineligible cheaper one", () => {
    const r = compareSupplierListings([
      cand({ supplierCode: "excluded-cheap", listingStatus: "EXCLUDED", costCents: 600, shippingCents: 50 }),
      cand({ supplierCode: "fair", costCents: 800, shippingCents: 100 }),
      cand({ supplierCode: "dearer", costCents: 850, shippingCents: 100 }),
    ], { maxDeliveryDays: 21 });
    expect(r.cheapestEligibleCode).toBe("fair");
    expect(r.eligibleCount).toBe(2);
    expect(r.rows.find((x) => x.supplierCode === "excluded-cheap")).toMatchObject({ eligible: false, cheapestEligible: false });
    expect(r.rows.find((x) => x.supplierCode === "excluded-cheap")!.reasons).toContain("listing is excluded");
  });

  it("ignores out-of-stock, disabled and too-slow listings", () => {
    const r = compareSupplierListings([
      cand({ supplierCode: "no-stock", costCents: 500, shippingCents: 0, inStockUnits: 0 }),
      cand({ supplierCode: "disabled", costCents: 520, shippingCents: 0, supplierEnabled: false }),
      cand({ supplierCode: "slow", costCents: 540, shippingCents: 0, deliveryDaysMax: 30 }),
      cand({ supplierCode: "ok", costCents: 900, shippingCents: 0 }),
    ], { maxDeliveryDays: 21 });
    expect(r.cheapestEligibleCode).toBe("ok");
    expect(r.rows.find((x) => x.supplierCode === "slow")!.reasons).toEqual(["delivery 30 days exceeds 21"]);
  });

  it("breaks a landed-cost tie in favour of the more reliable supplier", () => {
    const r = compareSupplierListings([
      cand({ supplierCode: "flaky", costCents: 900, shippingCents: 0, reliabilityScore: 0.5 }),
      cand({ supplierCode: "steady", costCents: 800, shippingCents: 100, reliabilityScore: 0.95 }),
    ], { maxDeliveryDays: 21 });
    expect(r.cheapestEligibleCode).toBe("steady");
  });

  it("names no supplier when none is eligible", () => {
    const r = compareSupplierListings([cand({ inStockUnits: 0 })], { maxDeliveryDays: 21 });
    expect(r.cheapestEligibleCode).toBeNull();
    expect(r.eligibleCount).toBe(0);
  });
});

describe("supplier comparison (database)", () => {
  it("lists only products with more than one listing and picks the cheapest eligible supplier", async () => {
    const product = await db.product.create({ data: { slug: "multi", title: "Multi source mug", dedupeKey: "test|multi", imageUrls: ["https://img.example.com/m.jpg"], published: true } });
    const single = await db.product.create({ data: { slug: "single", title: "Single source", dedupeKey: "test|single", imageUrls: ["https://img.example.com/s.jpg"], published: true } });
    const variant = await db.variant.create({ data: { productId: product.id, sku: "MULTI-1", optionLabel: "Std", priceCents: 2000, available: true } });
    const alpha = await db.supplier.create({ data: { code: "alpha", name: "Alpha", enabled: true } });
    const beta = await db.supplier.create({ data: { code: "beta", name: "Beta", enabled: true } });
    const gamma = await db.supplier.create({ data: { code: "gamma", name: "Gamma", enabled: true } });
    await db.supplierReliability.create({ data: { supplierId: alpha.id, score: 0.9 } });
    const listing = (supplierId: string, externalId: string, status: "PUBLISHED" | "EXCLUDED", costCents: number, shippingCents: number, stock: number, productId = product.id) =>
      db.supplierListing.create({ data: { supplierId, productId, externalId, status, costCents, shippingCents, deliveryDaysMax: 7, variants: { create: [{ variantId: variant.id, externalVariantId: `${externalId}-v`, costCents, stock }] } } });
    await listing(beta.id, "b1", "EXCLUDED", 600, 50, 5);
    await listing(gamma.id, "g1", "PUBLISHED", 700, 50, 0);
    await listing(alpha.id, "a1", "PUBLISHED", 800, 100, 5);
    await db.supplierListing.create({ data: { supplierId: alpha.id, productId: single.id, externalId: "solo", status: "PUBLISHED", costCents: 500, shippingCents: 0 } });

    const comparisons = await loadSupplierComparisons(db, 21);
    expect(comparisons).toHaveLength(1);
    expect(comparisons[0]).toMatchObject({ title: "Multi source mug", cheapestEligibleCode: "alpha", eligibleCount: 1 });
    expect(comparisons[0].rows.find((r) => r.supplierCode === "beta")!.reasons).toContain("listing is excluded");
    expect(comparisons[0].rows.find((r) => r.supplierCode === "gamma")!.reasons).toContain("no stock");
  });
});

// ---------- CSV route ----------

describe("monthly P&L CSV route", () => {
  it("returns the P&L as an attachment after the admin check, with escaped content", async () => {
    await seedPnl();
    const { GET } = await import("@/app/admin/finance/export.csv/route");
    const res = await GET();
    expect(guard.requireAdmin).toHaveBeenCalled();
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toContain("attachment");
    const body = await res.text();
    expect(body.split("\r\n")[0]).toMatch(/^month,/);
    expect(body).toContain("2026-11,2,150.00,20.00,39.00,6.00,4.95,4.95,100.05,65.00,15.05,1,30.00");
  });

  it("does not read any figures when the admin check fails", async () => {
    guard.requireAdmin.mockRejectedValueOnce(new Error("NEXT_REDIRECT /admin/login"));
    const { GET } = await import("@/app/admin/finance/export.csv/route");
    await expect(GET()).rejects.toThrow("NEXT_REDIRECT");
  });
});

// ---------- fixtures ----------

let seq = 0;

async function seedOrder(o: { number?: string; total: number; createdAt: Date; status?: string; paymentIntent?: string; sessionId?: string; productId?: string; variantId?: string }) {
  seq++;
  let productId = o.productId;
  let variantId = o.variantId;
  if (!productId || !variantId) {
    const p = await db.product.create({ data: { slug: `fin-${seq}`, title: `Fin ${seq}`, dedupeKey: `test|fin${seq}`, imageUrls: [], published: true } });
    const v = await db.variant.create({ data: { productId: p.id, sku: `FIN-${seq}`, optionLabel: "Std", priceCents: o.total, available: true } });
    productId = p.id;
    variantId = v.id;
  }
  const order = await db.order.create({
    data: {
      number: o.number ?? `SM-T-${seq}`,
      email: "buyer@example.com",
      status: (o.status ?? "PAID") as never,
      subtotalCents: o.total,
      totalCents: o.total,
      shippingAddress: {},
      createdAt: o.createdAt,
      stripePaymentIntent: o.paymentIntent,
      stripeSessionId: o.sessionId,
      items: { create: [{ variantId, productId, quantity: 1, unitPriceCents: o.total }] },
    },
  });
  return { order, variantId, productId };
}

async function seedBooked(orderId: string, c: { cost: number; shipping: number }) {
  const supplier = await db.supplier.upsert({ where: { code: "mock" }, update: {}, create: { code: "mock", name: "Mock", enabled: true } });
  seq++;
  await db.supplierOrder.create({
    data: { orderId, supplierId: supplier.id, idempotencyKey: `${orderId}:mock:${seq}`, status: "CONFIRMED", costCents: c.cost, shippingCents: c.shipping },
  });
}

/** A published listing with one in-stock supplier variant, so the order can be routed at sale. */
async function seedListing(productId: string, c: { cost: number; shipping: number }, variantId: string) {
  const supplier = await db.supplier.upsert({ where: { code: "mock" }, update: { enabled: true }, create: { code: "mock", name: "Mock", enabled: true } });
  seq++;
  const listing = await db.supplierListing.create({
    data: {
      supplierId: supplier.id, productId, externalId: `fl-${seq}`, status: "PUBLISHED", costCents: c.cost, shippingCents: c.shipping,
      deliveryDaysMax: 7,
      variants: { create: [{ variantId, externalVariantId: `fv-${seq}`, costCents: c.cost, stock: 10 }] },
    },
  });
  const sv = await db.supplierVariant.findFirstOrThrow({ where: { listingId: listing.id } });
  return { listingId: listing.id, svId: sv.id };
}
