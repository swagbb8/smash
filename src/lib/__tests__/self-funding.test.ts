import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient, type FundingMode } from "@prisma/client";
import Stripe from "stripe";
import { importFromSupplier } from "../automation/import";
import { routeVariant, submitOrderToSuppliers } from "../automation/fulfillment";
import { payDueSupplierOrders } from "../automation/supplier-payments";
import { prepareCheckout } from "../payments/checkout";
import { createPendingOrder, markOrderPaid } from "../payments/orders";
import { MockSupplier } from "../supplier/mock/adapter";
import { mockCatalog } from "../supplier/mock/catalog";
import { balances, postEntry } from "../finance/ledger";
import { businessFunds, fulfillmentDelayNotice } from "../finance/business-funds";
import type { ControlState } from "../commerce/controls";
import type { SupplierAdapter } from "../supplier/types";

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
const controls: ControlState = { liveCheckoutEnabled: false, supplierOrdersEnabled: true, emergencyShutdown: false, dailySupplierSpendCapCents: 10_000_000, perOrderSupplierCapCents: 1_000_000 };
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "JournalEntry","OrderApproval","FulfillmentAssignment","AutomationAlert","AutomationSettings","WebhookEvent","OrderEvent","SupplierOrder","SupplierReliability","OrderItem","Order","CartItem","Cart","SupplierVariant","SupplierListing","Variant","Product","Category","Supplier","ControlSettings","AuditLog","Refund","CheckoutReservation" RESTART IDENTITY CASCADE`);
});

let n = 0;
async function store(mode: FundingMode, extra: Record<string, unknown> = {}) {
  await db.automationSettings.create({ data: { id: "singleton", fundingMode: mode, supplierReserveCents: 0, maxSpendPerOrderCents: 1_000_000, maxSupplierSpendPerDayCents: 10_000_000, ...extra } });
  const mock = new MockSupplier(mockCatalog(10));
  await importFromSupplier(db, mock, { pagesPerKeyword: 1, pageSize: 10 });
  await db.supplier.update({ where: { code: "mock" }, data: { fundingType: "CARD_AUTO_BILLING" } });
  const v = await db.variant.findFirstOrThrow({ where: { available: true, product: { published: true } }, orderBy: { id: "asc" } });
  const r = (await routeVariant(db, v.id, 1))!;
  return { mock, v, cost: r.costCents + r.shippingCents, adapters: new Map<string, SupplierAdapter>([["mock", mock]]) };
}
async function paid(variantId: string) {
  const k = `c${++n}`;
  const prepared = await prepareCheckout(db, [{ variantId, quantity: 1 }]);
  const order = await createPendingOrder(db, prepared, `${k}@example.com`, `cs_${k}`);
  await markOrderPaid(db, { id: `cs_${k}`, payment_intent: null, customer_details: { email: `${k}@example.com`, address: {}, name: "" } } as unknown as Stripe.Checkout.Session);
  return order;
}
/** Stripe paid settled sales out to the business bank (as the Stripe sync books it). */
const payout = (cents: number, id = "po") => postEntry(db, { mode: "TEST", source: "stripe:txn", externalId: id, occurredAt: new Date(), memo: "payout", lines: [{ account: "bank", debit: cents }, { account: "stripe_available", credit: cents }] });

describe("self-funding: card-billed suppliers are paid only with business money already in", () => {
  it("waits for settled sales, tells new customers about the delay, then goes out and books the charge", async () => {
    const { v, cost, adapters, mock } = await store("SELF_FUNDING");
    const order = await paid(v.id);
    const first = await submitOrderToSuppliers(db, order.id, adapters, controls);
    expect(first[0]).toMatchObject({ outcome: "SKIPPED" });
    expect(first[0].reason).toMatch(/waiting for business money/);
    expect(mock.submitted.size).toBe(0);
    expect(await fulfillmentDelayNotice(db)).toMatch(/payments clear/);

    await payout(cost + 500);
    const second = await submitOrderToSuppliers(db, order.id, adapters, controls);
    expect(second[0].outcome).toBe("SUBMITTED");
    const b = await balances(db, "TEST");
    expect(b.bank).toBe(500); // the charge came out of the business bank in the books
    expect(b.cogs + b.shipping_expense).toBe(cost);
    expect((await businessFunds(db, "TEST")).availableCents).toBe(500);
  });

  it("six orders at once with money for one: one goes out, the rest wait", async () => {
    const { v, cost, adapters, mock } = await store("SELF_FUNDING");
    const orders = [await paid(v.id), await paid(v.id), await paid(v.id), await paid(v.id), await paid(v.id), await paid(v.id)];
    await payout(cost + Math.floor(cost / 2));
    await Promise.all(orders.map((o) => submitOrderToSuppliers(db, o.id, adapters, controls)));
    expect(mock.submitted.size).toBe(1);
  });

  it("funded automatic uses the approved float before payments settle, and only up to it", async () => {
    const { v, cost, adapters, mock } = await store("FUNDED_AUTOMATIC", { fundedFloatCents: 0, fundedFloatApprovedAt: new Date() });
    await db.automationSettings.update({ where: { id: "singleton" }, data: { fundedFloatCents: cost + Math.floor(cost / 2) } });
    const [a, b] = [await paid(v.id), await paid(v.id)];
    expect((await submitOrderToSuppliers(db, a.id, adapters, controls))[0].outcome).toBe("SUBMITTED");
    expect((await submitOrderToSuppliers(db, b.id, adapters, controls))[0].outcome).toBe("SKIPPED");
    expect(mock.submitted.size).toBe(1);
    expect(await fulfillmentDelayNotice(db)).toBeNull();
  });

  it("a float that was never approved counts for nothing", async () => {
    const { v, adapters, mock } = await store("FUNDED_AUTOMATIC", { fundedFloatCents: 1_000_000, fundedFloatApprovedAt: null });
    await submitOrderToSuppliers(db, (await paid(v.id)).id, adapters, controls);
    expect(mock.submitted.size).toBe(0);
  });
});

describe("manual mode", () => {
  it("holds every new order for approval and pays nothing automatically", async () => {
    const { v, adapters, mock } = await store("MANUAL", { autoPaySupplierOrders: true });
    await payout(1_000_000);
    const order = await paid(v.id);
    const r = await submitOrderToSuppliers(db, order.id, adapters, controls);
    expect(r[0].reason).toMatch(/manual mode/);
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("AWAITING_APPROVAL");
    expect(mock.submitted.size).toBe(0);
    expect(await payDueSupplierOrders(db, new Map())).toEqual([]);
  });
});

describe("supplier router", () => {
  it("prefers a supplier that bills automatically over a wallet you top up, at the same cost", async () => {
    const { v } = await store("SELF_FUNDING");
    const card = await db.supplier.findUniqueOrThrow({ where: { code: "mock" } });
    const sv = await db.supplierVariant.findFirstOrThrow({ where: { variantId: v.id }, include: { listing: true } });
    const wallet = await db.supplier.create({ data: { code: "walletco", name: "Wallet Co", kind: "API", connectionStatus: "CONNECTED", enabled: true, fundingType: "PREPAID_MANUAL_TOPUP" } });
    const l = await db.supplierListing.create({ data: { supplierId: wallet.id, productId: v.productId, externalId: "W1", status: "PUBLISHED", costCents: sv.listing.costCents, shippingCents: sv.listing.shippingCents } });
    await db.supplierVariant.create({ data: { listingId: l.id, variantId: v.id, externalVariantId: "WV1", costCents: sv.costCents, stock: 50 } });
    expect((await routeVariant(db, v.id, 1))!.supplierId).toBe(card.id);
    await db.supplierVariant.updateMany({ where: { externalVariantId: "WV1" }, data: { costCents: Math.floor(sv.costCents * 0.9) } });
    expect((await routeVariant(db, v.id, 1))!.supplierId).toBe(wallet.id); // a real saving still wins
  });
});
