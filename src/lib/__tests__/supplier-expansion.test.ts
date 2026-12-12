import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import Stripe from "stripe";
import { ProdigiAdapter, PRODIGI_SANDBOX_URL, validateTemplate, type ProdigiTemplate } from "../supplier/prodigi/adapter";
import { supplierNetwork, filterNetwork } from "../supplier/network";
import { importFromSupplier } from "../automation/import";
import { submitOrderToSuppliers } from "../automation/fulfillment";
import { payDueSupplierOrders } from "../automation/supplier-payments";
import { routeVariant } from "../automation/fulfillment";
import { prepareCheckout } from "../payments/checkout";
import { createPendingOrder, markOrderPaid } from "../payments/orders";
import { MockSupplier } from "../supplier/mock/adapter";
import { mockCatalog } from "../supplier/mock/catalog";
import type { ControlState } from "../commerce/controls";
import type { SupplierAdapter, SupplierOrderStatusView } from "../supplier/types";
import { postEntry } from "../finance/ledger";

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "FulfillmentAssignment","AutomationAlert","AutomationSettings","WebhookEvent","OrderEvent","SupplierOrder","SupplierReliability","OrderItem","Order","CartItem","Cart","SupplierVariant","SupplierListing","Variant","Product","Category","Supplier","ControlSettings","AuditLog","Refund","JournalEntry" RESTART IDENTITY CASCADE`);
});

const poster: ProdigiTemplate = { id: "smash-wave-16x20", title: "SMASH Wave poster", description: "Original abstract print.", category: "Wall art", sku: "GLOBAL-FAP-16X20", attributes: {}, designUrl: "https://example.com/wave.png" };

function recorded(routes: Record<string, (body: unknown) => unknown>) {
  const calls: { method: string; url: string; body: unknown; key: string | null }[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body, key: new Headers(init?.headers).get("X-API-Key") });
    const path = url.replace(PRODIGI_SANDBOX_URL, "").split("?")[0];
    const handler = routes[`${method} ${path}`];
    if (!handler) return new Response(JSON.stringify({ outcome: "NotFound" }), { status: 404, headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify(handler(body)), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}
const quote = (items: string, shipping: string, currency = "USD") => ({ outcome: "Created", quotes: [{ shipmentMethod: "Standard", costSummary: { items: { amount: items, currency }, shipping: { amount: shipping, currency } }, shipments: [] }] });
const product = (shipsTo: string[]) => ({ outcome: "Ok", product: { sku: poster.sku, description: "Fine art print", productDimensions: { width: 16, height: 20, units: "in" }, attributes: {}, printAreas: { default: { required: true } }, variants: [{ attributes: {}, shipsTo, printAreaSizes: { default: { horizontalResolution: 4800, verticalResolution: 6000 } } }] } });

describe("Prodigi adapter (recorded responses from the v4 docs)", () => {
  it("uses the sandbox by default, checks the key read-only, and prices from Prodigi's own US quote", async () => {
    const r = recorded({ "GET /Orders": () => ({ outcome: "Ok", orders: [] }), [`GET /products/${poster.sku}`]: () => product(["US", "GB"]), "POST /quotes": () => quote("12.40", "6.95") });
    const a = new ProdigiAdapter({ apiKey: "k", templates: [poster], fetchImpl: r.fetchImpl, sleep: async () => {} });
    expect((await a.probeConnection()).ok).toBe(true);
    const p = await a.getProduct(poster.id);
    expect(p!.variants[0]).toMatchObject({ externalVariantId: poster.id, costCents: 1240 });
    expect(p!.description).toContain("16 x 20 in");
    expect(r.calls.every((c) => c.url.startsWith(PRODIGI_SANDBOX_URL) && c.key === "k")).toBe(true);
    expect(r.calls.find((c) => c.method === "POST")!.body).toMatchObject({ destinationCountryCode: "US", currencyCode: "USD", items: [{ sku: poster.sku, copies: 1 }] });
    expect(await a.getFreight({ destinationCountry: "US", items: [{ externalVariantId: poster.id, quantity: 2 }] })).toEqual([{ method: "Standard", costCents: 695 }]);
  });

  it("does not offer a product that will not ship to the US, and refuses a non-USD quote", async () => {
    const r = recorded({ [`GET /products/${poster.sku}`]: () => product(["GB"]) });
    expect(await new ProdigiAdapter({ apiKey: "k", templates: [poster], fetchImpl: r.fetchImpl }).getProduct(poster.id)).toBeNull();
    const r2 = recorded({ [`GET /products/${poster.sku}`]: () => product(["US"]), "POST /quotes": () => quote("9.00", "4.00", "GBP") });
    await expect(new ProdigiAdapter({ apiKey: "k", templates: [poster], fetchImpl: r2.fetchImpl }).getProduct(poster.id)).rejects.toThrow(/not USD/);
  });

  it("refuses orders until switched on; then sends the documented order with an idempotency key", async () => {
    const order = { externalVariantId: poster.id, quantity: 1 };
    const req = { idempotencyKey: "o1:prodigi", orderNumber: "SM-1", shipping: { countryCode: "US", province: "IL", city: "Wheaton", address: "1 Main St", zip: "60187", customerName: "Ash K" }, items: [order], shippingMethod: "Standard" };
    await expect(new ProdigiAdapter({ apiKey: "k", templates: [poster] }).createOrder(req)).rejects.toThrow(/switched off/);
    const r = recorded({ "POST /Orders": () => ({ outcome: "alreadyExists", order: { id: "ord_840797", status: { stage: "InProgress", issues: [] } } }) });
    const a = new ProdigiAdapter({ apiKey: "k", templates: [poster], allowOrders: true, fetchImpl: r.fetchImpl });
    expect(await a.createOrder(req)).toEqual({ externalOrderId: "ord_840797", costCents: 0, status: "SUBMITTED" });
    expect(r.calls[0].body).toMatchObject({ merchantReference: "SM-1", idempotencyKey: "o1:prodigi", shippingMethod: "Standard", recipient: { name: "Ash K", address: { line1: "1 Main St", postalOrZipCode: "60187", countryCode: "US", townOrCity: "Wheaton", stateOrCounty: "IL" } }, items: [{ sku: poster.sku, copies: 1, sizing: "fillPrintArea", assets: [{ printArea: "default", url: poster.designUrl }] }] });
    await expect(a.createOrder({ ...req, shippingMethod: "Teleport" })).rejects.toThrow(/no shipping method/);
    const bad = recorded({ "POST /Orders": () => ({ outcome: "validationFailed" }) });
    await expect(new ProdigiAdapter({ apiKey: "k", templates: [poster], allowOrders: true, fetchImpl: bad.fetchImpl }).createOrder(req)).rejects.toThrow(/refused/);
  });

  it("reads tracking and cancels by the documented outcomes; rejects designs that are not https", async () => {
    const r = recorded({
      "GET /Orders/ord_1": () => ({ outcome: "Ok", order: { id: "ord_1", status: { stage: "InProgress" }, shipments: [{ status: "Shipped", carrier: { name: "USPS", service: "Ground" }, tracking: { number: "9400", url: "https://t" } }] } }),
      "POST /Orders/ord_1/actions/cancel": () => ({ outcome: "cancelled" }),
      "POST /Orders/ord_2/actions/cancel": () => ({ outcome: "actionNotAvailable" }),
    });
    const a = new ProdigiAdapter({ apiKey: "k", templates: [poster], fetchImpl: r.fetchImpl });
    expect(await a.getTracking("ord_1")).toMatchObject({ status: "SHIPPED", trackingNumber: "9400", carrier: "USPS" });
    await a.cancelOrder("ord_1");
    await expect(a.cancelOrder("ord_2")).rejects.toThrow(/could not cancel/);
    expect(validateTemplate({ ...poster, designUrl: "http://example.com/a.png" })).toMatch(/https/);
  });
});

describe("one spending limit for every supplier and payment method", () => {
  it("a CJ wallet payment and a card-billed order at the same moment cannot pass the shared daily limit", async () => {
    const mock = new MockSupplier(mockCatalog(10));
    await importFromSupplier(db, mock, { pagesPerKeyword: 1, pageSize: 10 });
    await db.supplier.update({ where: { code: "mock" }, data: { fundingType: "CARD_AUTO_BILLING" } });
    // Plenty of business money (TEST books for the sandbox supplier), so only the spending limit decides.
    await postEntry(db, { mode: "TEST", source: "bank:opening", externalId: "opening", occurredAt: new Date(), memo: "", lines: [{ account: "bank", debit: 10_000_000 }, { account: "owner_contributions", credit: 10_000_000 }] });
    const v = await db.variant.findFirstOrThrow({ where: { available: true, product: { published: true } }, orderBy: { id: "asc" } });
    const r = (await routeVariant(db, v.id, 1))!;
    const cardCost = r.costCents + r.shippingCents;
    const cjCost = 1_500;
    const cap = cardCost + cjCost - 1; // room for one of them, not both
    await db.automationSettings.create({ data: { id: "singleton", autoPaySupplierOrders: true, supplierReserveCents: 0, maxSpendPerOrderCents: 1_000_000, maxSupplierSpendPerDayCents: cap } });
    const controls: ControlState = { liveCheckoutEnabled: false, supplierOrdersEnabled: true, emergencyShutdown: false, dailySupplierSpendCapCents: 10_000_000, perOrderSupplierCapCents: 1_000_000 };

    const cj = await db.supplier.create({ data: { code: "cj", name: "CJ", kind: "API", connectionStatus: "CONNECTED", enabled: true, fundingType: "PREPAID_MANUAL_TOPUP" } });
    const o1 = await db.order.create({ data: { number: "SM-CJ", email: "a@b.c", status: "SUBMITTED_TO_SUPPLIER", subtotalCents: 1, totalCents: 1, shippingAddress: {} } as never });
    await db.supplierOrder.create({ data: { orderId: o1.id, supplierId: cj.id, idempotencyKey: `${o1.id}:cj`, status: "SUBMITTED", externalOrderId: "CJ1", paymentRef: "SHIP1", paymentStatus: "UNPAID", costCents: cjCost } });
    let paidCalls = 0;
    const cjAdapter = { code: "cj", getBalance: async () => ({ availableCents: 1_000_000 }), getOrderStatus: async (): Promise<SupplierOrderStatusView> => ({ status: "UNPAID", paid: false }), payOrder: async () => { paidCalls++; await new Promise((x) => setTimeout(x, 100)); } } as unknown as SupplierAdapter;

    const prepared = await prepareCheckout(db, [{ variantId: v.id, quantity: 1 }]);
    const order = await createPendingOrder(db, prepared, "card@example.com", "cs_card");
    await markOrderPaid(db, { id: "cs_card", payment_intent: null, customer_details: { email: "card@example.com", address: {}, name: "" } } as unknown as Stripe.Checkout.Session);

    const [sub] = await Promise.all([
      submitOrderToSuppliers(db, order.id, new Map<string, SupplierAdapter>([["mock", mock]]), controls),
      payDueSupplierOrders(db, new Map([["cj", cjAdapter]])),
    ]);
    const submitted = sub.some((x) => x.outcome === "SUBMITTED") ? 1 : 0;
    expect(submitted + paidCalls).toBe(1);
  });
});

describe("Supplier Network shows proof, not names", () => {
  it("moves a supplier up only with evidence", async () => {
    let net = await supplierNetwork(db);
    const by = (c: string) => net.find((e) => e.code === c)!;
    expect(by("eprolo").maturity).toBe("Under research");
    expect(by("eprolo").accessRequest).toContain("SMASH");
    expect(by("prodigi").maturity).toBe("Credentials required");
    expect(by("cj").maturity).toBe("Credentials required");
    await db.supplier.create({ data: { code: "prodigi", name: "Prodigi", kind: "API", connectionStatus: "CREDENTIALS_SAVED", encryptedCredentials: "x", enabled: false } });
    net = await supplierNetwork(db);
    expect(by("prodigi").maturity).toBe("Adapter implemented");
    expect(filterNetwork(net, { docs: true }).some((e) => e.code === "prodigi")).toBe(true);
    expect(filterNetwork(net, { dept: "Pets" }).map((e) => e.code)).toContain("essentialpet");
  });
});
