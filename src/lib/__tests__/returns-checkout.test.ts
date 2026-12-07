import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type Stripe from "stripe";
import { computeShipping, type ShippingLine } from "../checkout/shipping";
import { DEFAULT_CHECKOUT_SETTINGS, parseTierText, parseWeightTiers, saveCheckoutSettings, validateCheckoutSettings, type CheckoutSettingsValue } from "../checkout/settings";
import { computeTax, productTaxCode, stateFromAddress, stateJurisdiction, taxableBase } from "../checkout/tax";
import { prepareCheckout, stripeTaxParams, toStripeLineItems } from "../payments/checkout";
import { createPendingOrder, markOrderPaid, expireOrder } from "../payments/orders";
import { CustomerFacingError } from "../errors";
import { makeDb, TRUNCATE_ALL, seedOrder, uniq } from "./returns-helpers";

const db = makeDb();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => { await db.$executeRawUnsafe(TRUNCATE_ALL); });

const S = (o: Partial<CheckoutSettingsValue> = {}): CheckoutSettingsValue => ({ ...DEFAULT_CHECKOUT_SETTINGS, ...o });
const TIERS = [{ upToG: 500, costCents: 399 }, { upToG: 2000, costCents: 599 }, { upToG: 5000, costCents: 999 }];
const line = (o: Partial<ShippingLine> = {}): ShippingLine => ({ variantId: "v", quantity: 1, weightGrams: 300, freightCentsPerUnit: 450, ...o });
const base = { subtotalCents: 2000, freeThresholdCents: 5000 };

describe("shipping calculation (pure)", () => {
  it("ships free at or above the threshold, whatever the data says", () => {
    expect(computeShipping({ subtotalCents: 5000, freeThresholdCents: 5000, lines: [line()], settings: S({ weightTiers: TIERS }) })).toMatchObject({ cents: 0, source: "FREE_THRESHOLD" });
    expect(computeShipping({ subtotalCents: 4999, freeThresholdCents: 5000, lines: [line()], settings: S({ weightTiers: TIERS }) }).cents).toBeGreaterThan(0);
  });
  it("uses the flat fallback when the lines carry no weight and no freight", () => {
    const r = computeShipping({ ...base, lines: [line({ weightGrams: null, freightCentsPerUnit: null })], settings: S({ weightTiers: TIERS }) });
    expect(r).toMatchObject({ cents: 599, source: "FLAT_FALLBACK" });
  });
  it("replaces the flat rate where data exists: freight only, weight only, and the higher of both", () => {
    const lines = [line({ quantity: 2 })]; // 600 g, freight 900
    expect(computeShipping({ ...base, lines, settings: S({ weightTiers: TIERS }) })).toMatchObject({ cents: 900, source: "HIGHER_OF", freightCents: 900, weightCents: 599 });
    expect(computeShipping({ ...base, lines, settings: S({ shippingStrategy: "WEIGHT_TIERS", weightTiers: TIERS }) })).toMatchObject({ cents: 599, source: "WEIGHT_TIERS", weightG: 600 });
    expect(computeShipping({ ...base, lines, settings: S({ shippingStrategy: "SUPPLIER_FREIGHT" }) })).toMatchObject({ cents: 900, source: "SUPPLIER_FREIGHT" });
    // Only freight known: the strategy uses what exists.
    expect(computeShipping({ ...base, lines: [line({ weightGrams: null })], settings: S({ weightTiers: TIERS }) })).toMatchObject({ cents: 450, source: "SUPPLIER_FREIGHT" });
    expect(computeShipping({ ...base, lines: [line({ freightCentsPerUnit: null })], settings: S({ weightTiers: TIERS }) })).toMatchObject({ cents: 399, source: "WEIGHT_TIERS" });
  });
  it("adds markup to freight and handling to any calculated amount, but not to the flat fallback", () => {
    expect(computeShipping({ ...base, lines: [line()], settings: S({ shippingStrategy: "SUPPLIER_FREIGHT", freightMarkupBps: 1000, handlingCents: 100 }) }).cents).toBe(495 + 100);
    expect(computeShipping({ ...base, lines: [line({ freightCentsPerUnit: null })], settings: S({ shippingStrategy: "SUPPLIER_FREIGHT", handlingCents: 100 }) }).cents).toBe(599);
  });
  it("one line without data makes that component unknown for the whole order", () => {
    const r = computeShipping({ ...base, lines: [line(), line({ variantId: "w", weightGrams: null, freightCentsPerUnit: null })], settings: S({ weightTiers: TIERS }) });
    expect(r.source).toBe("FLAT_FALLBACK");
  });
  it("a package heavier than the top tier has no rate and falls back", () => {
    const r = computeShipping({ ...base, lines: [line({ weightGrams: 6000, freightCentsPerUnit: null })], settings: S({ shippingStrategy: "WEIGHT_TIERS", weightTiers: TIERS }) });
    expect(r.source).toBe("FLAT_FALLBACK");
  });
  it("parses and validates owner tier text", () => {
    expect(parseTierText("500=3.99, 2000=5.99")).toEqual({ ok: true, tiers: [{ upToG: 500, costCents: 399 }, { upToG: 2000, costCents: 599 }] });
    expect(parseTierText("abc").ok).toBe(false);
    expect(parseTierText("500=1,500=2").ok).toBe(false);
    expect(parseWeightTiers([{ upToG: 100, costCents: 5 }, { upToG: -1, costCents: 5 }, "x"])).toEqual([{ upToG: 100, costCents: 5 }]);
    expect(validateCheckoutSettings(S({ shippingStrategy: "WEIGHT_TIERS" }))).toContain("Add at least one weight tier, or pick another shipping method");
    expect(validateCheckoutSettings(S({ defaultTaxCode: "bad" })).length).toBe(1);
  });
});

describe("tax calculation (pure)", () => {
  const rates = [{ jurisdiction: "US-IL", rateBps: 625, registered: true }, { jurisdiction: "US-WI", rateBps: 500, registered: false }];
  it("OFF adds nothing and STRIPE_TAX defers to Stripe", () => {
    expect(computeTax({ mode: "OFF", taxableCents: 10000, state: "IL", rates })).toMatchObject({ taxCents: 0, status: "NONE" });
    expect(computeTax({ mode: "STRIPE_TAX", taxableCents: 10000, state: "IL", rates })).toMatchObject({ taxCents: 0, status: "STRIPE_PENDING" });
  });
  it("TABLE applies the registered rate with cent rounding", () => {
    expect(computeTax({ mode: "TABLE", taxableCents: 1999, state: "il", rates })).toEqual({ mode: "TABLE", taxCents: 125, status: "CALCULATED", jurisdiction: "US-IL", rateBps: 625 });
  });
  it("TABLE collects nothing without nexus, and flags a missing state", () => {
    expect(computeTax({ mode: "TABLE", taxableCents: 1000, state: "WI", rates })).toMatchObject({ taxCents: 0, status: "NO_NEXUS" });
    expect(computeTax({ mode: "TABLE", taxableCents: 1000, state: "TX", rates })).toMatchObject({ taxCents: 0, status: "NO_NEXUS" });
    expect(computeTax({ mode: "TABLE", taxableCents: 1000, state: "", rates })).toMatchObject({ taxCents: 0, status: "UNCONFIGURED" });
  });
  it("taxable base follows the discount and the shipping switch and is never negative", () => {
    expect(taxableBase({ subtotalCents: 5000, discountCents: 500, shippingCents: 600, taxShipping: false })).toBe(4500);
    expect(taxableBase({ subtotalCents: 5000, discountCents: 500, shippingCents: 600, taxShipping: true })).toBe(5100);
    expect(taxableBase({ subtotalCents: 100, discountCents: 500, shippingCents: 0, taxShipping: false })).toBe(0);
  });
  it("reads the product tax code tolerantly: product field, then owner default, then nothing", () => {
    expect(productTaxCode({ taxCode: "txcd_20010000" }, { defaultTaxCode: "txcd_99999999" })).toBe("txcd_20010000");
    expect(productTaxCode({}, { defaultTaxCode: "txcd_99999999" })).toBe("txcd_99999999");
    expect(productTaxCode({ taxCode: "garbage" }, { defaultTaxCode: null })).toBeUndefined();
    expect(productTaxCode(undefined, { defaultTaxCode: null })).toBeUndefined();
    expect(stateJurisdiction(" il ")).toBe("US-IL");
    expect(stateJurisdiction("Illinois")).toBeNull();
    expect(stateFromAddress({ state: "il" })).toBe("IL");
  });
});

async function seedCatalog(opts: { price?: number; weight?: number | null; freight?: number | null; stock?: number } = {}) {
  const supplier = await db.supplier.create({ data: { code: `m${uniq()}`, name: "m", enabled: true } });
  const id = uniq();
  const product = await db.product.create({ data: { slug: `p-${id}`, title: "Widget", dedupeKey: `k-${id}`, published: true } });
  const variant = await db.variant.create({ data: { productId: product.id, sku: `S-${id}`, optionLabel: "Std", priceCents: opts.price ?? 2000, weightGrams: opts.weight === undefined ? 300 : opts.weight } });
  if (opts.freight !== null) {
    const listing = await db.supplierListing.create({ data: { supplierId: supplier.id, productId: product.id, externalId: `e-${id}`, status: "PUBLISHED", costCents: 500, shippingCents: opts.freight ?? 450 } });
    await db.supplierVariant.create({ data: { listingId: listing.id, variantId: variant.id, externalVariantId: `x-${id}`, costCents: 500, stock: opts.stock ?? 10 } });
  }
  return { variant };
}

describe("prepareCheckout with shipping and tax", () => {
  it("keeps the flat fallback when no weight or freight exists, and stores how it was worked out", async () => {
    const { variant } = await seedCatalog({ weight: null, freight: null });
    const p = await prepareCheckout(db, [{ variantId: variant.id, quantity: 1 }]);
    expect(p).toMatchObject({ shippingCents: 599, shippingSource: "FLAT_FALLBACK", taxCents: 0, taxMode: "OFF", totalCents: 2599 });
  });
  it("uses supplier freight and weight tiers where data exists", async () => {
    const { variant } = await seedCatalog({ weight: 300, freight: 450 });
    await saveCheckoutSettings(db, S({ weightTiers: TIERS }));
    const p = await prepareCheckout(db, [{ variantId: variant.id, quantity: 1 }]);
    expect(p).toMatchObject({ shippingCents: 450, shippingSource: "HIGHER_OF", shippingWeightG: 300 });
    const free = await prepareCheckout(db, [{ variantId: variant.id, quantity: 3 }]); // 6000 >= default 5000 threshold
    expect(free).toMatchObject({ shippingCents: 0, shippingSource: "FREE_THRESHOLD" });
  });
  it("TABLE mode adds tax to the total, requires a state, and the order stores every figure", async () => {
    const { variant } = await seedCatalog();
    await saveCheckoutSettings(db, S({ taxMode: "TABLE" }));
    await db.taxRate.create({ data: { jurisdiction: "US-IL", rateBps: 625 } });
    await expect(prepareCheckout(db, [{ variantId: variant.id, quantity: 1 }])).rejects.toBeInstanceOf(CustomerFacingError);
    const est = await prepareCheckout(db, [{ variantId: variant.id, quantity: 1 }], { estimate: true });
    expect(est).toMatchObject({ taxCents: 0, taxStatus: "UNCONFIGURED" });
    const p = await prepareCheckout(db, [{ variantId: variant.id, quantity: 1 }], { state: "IL" });
    expect(p.taxCents).toBe(125); // 6.25% of 2000, shipping untaxed by default
    expect(p.totalCents).toBe(2000 + 450 + 125);
    const items = toStripeLineItems(p);
    expect(items.map((i) => i.price_data?.unit_amount)).toEqual([2000, 450, 125]);
    expect(items[2].price_data?.product_data?.name).toContain("IL");
    const order = await createPendingOrder(db, p, "pending@checkout", "cs_t1");
    expect(order).toMatchObject({ taxCents: 125, taxMode: "TABLE", taxJurisdiction: "US-IL", taxRateBps: 625, taxStatus: "CALCULATED", shippingSource: "SUPPLIER_FREIGHT" });
    expect(order.totalCents).toBe(order.subtotalCents - order.discountCents + order.shippingCents + order.taxCents);
  });
  it("STRIPE_TAX marks line items tax-exclusive with tax codes and turns on automatic tax", async () => {
    const { variant } = await seedCatalog();
    await saveCheckoutSettings(db, S({ taxMode: "STRIPE_TAX", defaultTaxCode: "txcd_99999999" }));
    const p = await prepareCheckout(db, [{ variantId: variant.id, quantity: 1 }]);
    expect(p).toMatchObject({ taxCents: 0, taxStatus: "STRIPE_PENDING" });
    const items = toStripeLineItems(p);
    expect(items[0].price_data).toMatchObject({ tax_behavior: "exclusive", product_data: { tax_code: "txcd_99999999" } });
    expect(items[1].price_data?.product_data?.tax_code).toBe("txcd_92010001");
    expect(stripeTaxParams(p)).toEqual({ automatic_tax: { enabled: true } });
    expect(stripeTaxParams({ taxMode: "OFF" })).toEqual({});
  });
});

describe("payment and expiry with tax", () => {
  const session = (id: string, extra: object) => ({ id, payment_intent: "pi_x", amount_total: 0, customer_details: { email: "b@example.com", name: "B", address: { state: "WI", country: "US" } }, ...extra }) as unknown as Stripe.Checkout.Session;
  it("Stripe Tax: the tax Stripe computed is stored and the order total follows what was paid", async () => {
    const { variant } = await seedCatalog();
    await saveCheckoutSettings(db, S({ taxMode: "STRIPE_TAX" }));
    const p = await prepareCheckout(db, [{ variantId: variant.id, quantity: 1 }]);
    const o = await createPendingOrder(db, p, "x@y.z", "cs_st");
    await markOrderPaid(db, session("cs_st", { amount_total: o.totalCents + 180, total_details: { amount_tax: 180 } }));
    const after = await db.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(after).toMatchObject({ status: "PAID", taxCents: 180, taxStatus: "STRIPE_CALCULATED", totalCents: o.totalCents + 180 });
    expect(await db.orderEvent.count({ where: { orderId: o.id, type: "NOTE" } })).toBe(0);
  });
  it("TABLE: a shipping address in another state than the quoted one is flagged, never blocked", async () => {
    const { variant } = await seedCatalog();
    await saveCheckoutSettings(db, S({ taxMode: "TABLE" }));
    await db.taxRate.create({ data: { jurisdiction: "US-IL", rateBps: 625 } });
    const p = await prepareCheckout(db, [{ variantId: variant.id, quantity: 1 }], { state: "IL" });
    const o = await createPendingOrder(db, p, "x@y.z", "cs_tb");
    await markOrderPaid(db, session("cs_tb", { amount_total: o.totalCents }));
    expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("PAID");
    const ev = await db.orderEvent.findFirst({ where: { orderId: o.id, type: "ATTENTION" } });
    expect(ev?.message).toContain("US-IL");
  });
  it("an expired checkout becomes EXPIRED, and a later payment is flagged, not revived", async () => {
    const { variant } = await seedCatalog();
    const o = await createPendingOrder(db, await prepareCheckout(db, [{ variantId: variant.id, quantity: 1 }]), "x@y.z", "cs_ex");
    expect(await expireOrder(db, "cs_ex")).toMatchObject({ changed: true, status: "EXPIRED" });
    expect(await expireOrder(db, "cs_ex")).toMatchObject({ changed: false });
    await markOrderPaid(db, session("cs_ex", { amount_total: o.totalCents }));
    expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("EXPIRED");
    expect(await db.orderEvent.count({ where: { orderId: o.id, type: "ATTENTION" } })).toBe(1);
  });
  it("tax collected is not revenue in the profit report", async () => {
    const { order } = await seedOrder(db, { status: "SHIPPED", tax: 200, price: 2000, qty: 1, supplier: { status: "CONFIRMED", cost: 800 } });
    const { loadOrderEconomics } = await import("../finance/profit");
    const rows = await loadOrderEconomics(db);
    expect(rows.find((r) => r.orderId === order.id)!.actual.revenueCents).toBe(2000);
  });
});
