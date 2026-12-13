import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { payDueSupplierOrders } from "../automation/supplier-payments";
import { businessFunds, fulfillmentDelayNotice } from "../finance/business-funds";
import { refreshMercury, saveMercuryToken } from "../finance/bank";
import { createSupplierCard, decideIssuingAuthorization, handleIssuingAuthorizationRequest, refreshIssuingBalance, type IssuingApi } from "../finance/issuing";
import { balances, postEntry } from "../finance/ledger";
import type { SupplierAdapter, SupplierOrderStatusView } from "../supplier/types";

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$executeRawUnsafe(`TRUNCATE "ControlSettings","IssuingCard","FinanceConnection" RESTART IDENTITY CASCADE`); await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "IssuingCard","FinanceConnection","JournalEntry","AutomationAlert","AutomationSettings","OrderEvent","SupplierOrder","Order","Supplier","ControlSettings","AuditLog","CheckoutReservation" RESTART IDENTITY CASCADE`);
});

const NOW = new Date("2026-12-14T15:00:00Z");
let seq = 0;
async function cjOrder(costCents: number, extra: Record<string, unknown> = {}) {
  const s = await db.supplier.upsert({ where: { code: "cj" }, create: { code: "cj", name: "CJ", kind: "API", connectionStatus: "CONNECTED", enabled: true, fundingType: "PREPAID_MANUAL_TOPUP" }, update: {} });
  const n = ++seq;
  const o = await db.order.create({ data: { number: `SM-A${n}`, email: "a@b.c", status: "SUBMITTED_TO_SUPPLIER", subtotalCents: 1, totalCents: 1, shippingAddress: {} } as never });
  return db.supplierOrder.create({ data: { orderId: o.id, supplierId: s.id, idempotencyKey: `${o.id}:cj`, status: "SUBMITTED", externalOrderId: `CJ${n}`, paymentRef: `SHIP${n}`, paymentStatus: "UNPAID", costCents, shippingCents: 300, ...extra } });
}
function cjFake(opts: { intercept?: boolean; wallet?: number } = {}) {
  const calls = { pay: 0, cart: [] as string[] };
  const paid = new Set<string>();
  const a = {
    code: "cj",
    getBalance: async () => ({ availableCents: opts.wallet ?? 100_000 }),
    getOrderStatus: async (id: string): Promise<SupplierOrderStatusView> => ({ status: paid.has(id) ? "UNSHIPPED" : "CREATED", paid: paid.has(id) }),
    payOrder: async () => { calls.pay++; },
    addToCart: async (ids: string[]) => { calls.cart.push(...ids); return opts.intercept ? { added: [], intercepted: ids } : { added: ids, intercepted: [] }; },
  } as unknown as SupplierAdapter;
  return { a, calls, paid, adapters: new Map([["cj", a]]) };
}
const settings = (over: Record<string, unknown>) => db.automationSettings.create({ data: { id: "singleton", autoPaySupplierOrders: true, supplierReserveCents: 2000, maxSpendPerOrderCents: 50_000, maxSupplierSpendPerDayCents: 100_000, cjPaymentPath: "CJ_AUTO_PAY", ...over } });

describe("CJ Auto Payment path (orders added to CJ's cart; CJ pays them on its schedule)", () => {
  it("adds a funded order to the cart, never pays it itself, and books it once CJ shows it paid", async () => {
    await settings({ cjAutoPaySource: "WALLET" });
    const so = await cjOrder(4_000);
    const f = cjFake();
    expect((await payDueSupplierOrders(db, f.adapters, NOW))[0].note).toMatch(/cart/);
    expect(f.calls.cart).toEqual([so.externalOrderId]);
    expect((await db.supplierOrder.findUniqueOrThrow({ where: { id: so.id } })).paymentStatus).toBe("SUPPLIER_AUTOPAY");
    await payDueSupplierOrders(db, f.adapters, NOW); // still waiting for CJ's daily run: nothing new
    expect(f.calls.cart).toHaveLength(1);
    f.paid.add(so.externalOrderId!); // CJ's scheduled Auto Payment ran
    expect((await payDueSupplierOrders(db, f.adapters, NOW))[0]).toMatchObject({ outcome: "PAID", note: "paid by CJ Auto Payment" });
    expect(f.calls.pay).toBe(0);
    expect((await balances(db, "LIVE")).cj_wallet).toBe(-4_000);
  });

  it("orders in CJ's cart count against the shared daily limit", async () => {
    await settings({ cjAutoPaySource: "WALLET", maxSupplierSpendPerDayCents: 7_000 });
    await cjOrder(4_000); await cjOrder(4_000);
    const f = cjFake();
    await payDueSupplierOrders(db, f.adapters, NOW);
    expect(f.calls.cart).toHaveLength(1);
  });

  it("paying by the card bound in CJ needs verified business money; the books alone are not enough", async () => {
    await settings({ cjAutoPaySource: "CARD", supplierCardSource: "BUSINESS_DEBIT" });
    await postEntry(db, { mode: "LIVE", source: "stripe:txn", externalId: "po", occurredAt: NOW, memo: "", lines: [{ account: "bank", debit: 500_000 }, { account: "stripe_available", credit: 500_000 }] });
    const so = await cjOrder(4_000);
    const f = cjFake();
    expect((await payDueSupplierOrders(db, f.adapters, NOW))[0].outcome).toBe("AWAITING_FUNDS");
    expect(f.calls.cart).toHaveLength(0);
    await db.financeConnection.create({ data: { code: "mercury", status: "CONNECTED", availableCents: 50_000, checkedAt: new Date(NOW.getTime() - 5 * 60_000) } });
    await payDueSupplierOrders(db, f.adapters, NOW);
    expect(f.calls.cart).toEqual([so.externalOrderId]);
    f.paid.add(so.externalOrderId!);
    await payDueSupplierOrders(db, f.adapters, NOW);
    expect((await db.supplierOrder.findUniqueOrThrow({ where: { id: so.id } })).paymentStatus).toBe("PAID");
  });

  it("an order CJ keeps out of the cart goes back and the owner is told; a late CJ payment is flagged once", async () => {
    await settings({ cjAutoPaySource: "WALLET" });
    const so = await cjOrder(4_000);
    await payDueSupplierOrders(db, cjFake({ intercept: true }).adapters, NOW);
    expect((await db.supplierOrder.findUniqueOrThrow({ where: { id: so.id } })).paymentStatus).toBe("UNPAID");
    expect(await db.automationAlert.count({ where: { dedupeKey: `cart-refused:${so.id}` } })).toBe(1);
    const f = cjFake();
    await payDueSupplierOrders(db, f.adapters, NOW);
    const later = new Date(NOW.getTime() + 40 * 3600_000);
    await payDueSupplierOrders(db, f.adapters, later);
    await payDueSupplierOrders(db, f.adapters, later);
    expect(await db.automationAlert.count({ where: { dedupeKey: `autopay-late:${so.id}` } })).toBe(1);
    expect(f.calls.pay).toBe(0);
  });

  it("switching back to wallet payments never pays an order already handed to CJ's Auto Payment", async () => {
    await settings({ cjAutoPaySource: "WALLET" });
    await cjOrder(4_000);
    const f = cjFake();
    await payDueSupplierOrders(db, f.adapters, NOW);
    await db.automationSettings.update({ where: { id: "singleton" }, data: { cjPaymentPath: "SMASH_WALLET" } });
    await payDueSupplierOrders(db, f.adapters, NOW);
    expect(f.calls.pay).toBe(0);
  });
});

describe("funding priority: only verified balances approve spending", () => {
  it("books alone never count; a fresh bank balance does; a stale one does not; charges since the read are subtracted", async () => {
    await db.automationSettings.create({ data: { id: "singleton", supplierReserveCents: 1_000, supplierCardSource: "BUSINESS_DEBIT" } });
    await postEntry(db, { mode: "LIVE", source: "stripe:txn", externalId: "po", occurredAt: NOW, memo: "", lines: [{ account: "bank", debit: 900_000 }, { account: "stripe_available", credit: 900_000 }] });
    expect(await businessFunds(db, "LIVE", { costCents: 100, now: NOW })).toMatchObject({ ok: false, verifiedCents: null });
    const read = new Date(NOW.getTime() - 10 * 60_000);
    await db.financeConnection.create({ data: { code: "mercury", status: "CONNECTED", availableCents: 20_000, checkedAt: read, accountName: "Mercury checking" } });
    await postEntry(db, { mode: "LIVE", source: "supplier:charge", externalId: "c1", occurredAt: new Date(NOW.getTime() - 60_000), memo: "", lines: [{ account: "cogs", debit: 5_000 }, { account: "bank", credit: 5_000 }] });
    const f = await businessFunds(db, "LIVE", { costCents: 14_000, now: NOW });
    expect(f).toMatchObject({ ok: true, source: "verified-bank", verifiedCents: 20_000 - 5_000 - 1_000 });
    expect((await businessFunds(db, "LIVE", { costCents: 14_001, now: NOW })).ok).toBe(false);
    await db.financeConnection.update({ where: { code: "mercury" }, data: { checkedAt: new Date(NOW.getTime() - 31 * 60_000) } });
    expect((await businessFunds(db, "LIVE", { costCents: 100, now: NOW })).ok).toBe(false);
  });

  it("the approved float is used only when verified money is short, as a rolling 7-day allowance", async () => {
    await db.automationSettings.create({ data: { id: "singleton", supplierReserveCents: 0, fundingMode: "FUNDED_AUTOMATIC", fundedFloatCents: 10_000, fundedFloatApprovedAt: NOW } });
    expect(await businessFunds(db, "LIVE", { costCents: 6_000, now: NOW })).toMatchObject({ ok: true, source: "approved-float" });
    await postEntry(db, { mode: "LIVE", source: "supplier:charge", externalId: "c1", occurredAt: NOW, memo: "", lines: [{ account: "cogs", debit: 6_000 }, { account: "bank", credit: 6_000 }] });
    expect((await businessFunds(db, "LIVE", { costCents: 6_000, now: NOW })).ok).toBe(false);
    expect((await businessFunds(db, "LIVE", { costCents: 6_000, now: new Date(NOW.getTime() + 8 * 86_400_000) })).ok).toBe(true);
  });

  it("tells customers the real expected date from Stripe's availability dates", async () => {
    await db.automationSettings.create({ data: { id: "singleton" } });
    const s = await db.supplier.create({ data: { code: "x", name: "X", kind: "API", connectionStatus: "CONNECTED", enabled: true } });
    void s;
    const o = await db.order.create({ data: { number: "SM-W", email: "a@b.c", status: "PAID", subtotalCents: 1, totalCents: 1, shippingAddress: {} } as never });
    await db.orderEvent.create({ data: { orderId: o.id, type: "SUPPLIER_HELD", message: "printful: waiting for business money ($0.00 available, $12.00 needed)", createdAt: NOW } });
    await postEntry(db, { mode: "LIVE", source: "stripe:txn", externalId: "ch1", occurredAt: NOW, availableOn: new Date("2026-12-16T00:00:00Z"), memo: "", lines: [{ account: "stripe_pending", debit: 100 }, { account: "sales_revenue", credit: 100 }] });
    expect(await fulfillmentDelayNotice(db, NOW)).toMatch(/Dec 1[56]/);
  });
});

describe("read-only bank balance (Mercury)", () => {
  it("reads the checking account's available balance and keeps no account numbers", async () => {
    await saveMercuryToken(db, "secret-token-abcdefghijklmnop");
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer secret-token-abcdefghijklmnop");
      return new Response(JSON.stringify({ accounts: [
        { id: "sav", name: "Savings", kind: "savings", status: "active", availableBalance: 9999, accountNumber: "111", routingNumber: "222" },
        { id: "chk", name: "Ops", kind: "checking", status: "active", availableBalance: 1234.56, currentBalance: 1300, accountNumber: "333", routingNumber: "444" },
      ] }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    expect(await refreshMercury(db, fetchImpl, NOW)).toBe(123_456);
    const row = await db.financeConnection.findUniqueOrThrow({ where: { code: "mercury" } });
    expect(row).toMatchObject({ accountId: "chk", accountName: "Ops", availableCents: 123_456, status: "CONNECTED" });
    expect(JSON.stringify(row)).not.toMatch(/333|444|secret-token/);
    expect(await refreshMercury(db, (async () => new Response("no", { status: 401 })) as unknown as typeof fetch, NOW)).toBeNull();
    expect((await db.financeConnection.findUniqueOrThrow({ where: { code: "mercury" } })).status).toBe("ERROR");
  });
});

describe("Stripe card (Issuing), against Stripe's documented objects", () => {
  function issuingFake(enabled = true) {
    const calls: string[] = [];
    const api: IssuingApi = {
      balance: { retrieve: async () => (enabled ? { issuing: { available: [{ amount: 30_000, currency: "usd" }] } } : {}) },
      issuing: {
        cards: { create: async (p) => { calls.push(`create:${JSON.stringify(p)}`); return { id: "ic_1", last4: "4242", status: "active" }; } },
        authorizations: { approve: async (id) => { calls.push(`approve:${id}`); }, decline: async (id) => { calls.push(`decline:${id}`); } },
      },
    };
    return { api, calls };
  }

  it("reports unavailable until Stripe enables Issuing; reads the verified card balance when it does", async () => {
    expect(await refreshIssuingBalance(db, issuingFake(false).api, NOW)).toBeNull();
    expect((await db.financeConnection.findUniqueOrThrow({ where: { code: "stripe-issuing" } })).status).toBe("UNAVAILABLE");
    expect(await refreshIssuingBalance(db, issuingFake().api, NOW)).toBe(30_000);
  });

  it("creates a supplier card with Stripe spending limits and keeps only the last four digits", async () => {
    const f = issuingFake();
    await createSupplierCard(db, f.api, { cardholderId: "ich_1", supplierCode: "printful", perAuthCents: 20_000, dailyCents: 50_000 });
    expect(f.calls[0]).toContain('"interval":"per_authorization"');
    const card = await db.issuingCard.findUniqueOrThrow({ where: { id: "ic_1" } });
    expect(card.last4).toBe("4242");
    expect(Object.keys(card)).not.toContain("number");
  });

  it("approves only charges that match an order SMASH sent that supplier, with verified balance and no pause", async () => {
    const f = issuingFake();
    await createSupplierCard(db, f.api, { cardholderId: "ich_1", supplierCode: "printful", perAuthCents: 20_000, dailyCents: 50_000 });
    await refreshIssuingBalance(db, f.api, NOW);
    const s = await db.supplier.create({ data: { code: "printful", name: "Printful", kind: "API", connectionStatus: "CONNECTED", enabled: true, fundingType: "CARD_AUTO_BILLING" } });
    const o = await db.order.create({ data: { number: "SM-I", email: "a@b.c", status: "SUBMITTED_TO_SUPPLIER", subtotalCents: 1, totalCents: 1, shippingAddress: {} } as never });
    await db.supplierOrder.create({ data: { orderId: o.id, supplierId: s.id, idempotencyKey: "pf", status: "SUBMITTED", costCents: 10_000, createdAt: NOW } });
    const auth = (amount: number, name = "PRINTFUL INC", card = "ic_1") => ({ id: `iauth_${amount}`, amount, currency: "usd", card: { id: card }, merchant_data: { name } });
    expect((await decideIssuingAuthorization(db, auth(10_500), NOW)).approve).toBe(true);
    expect((await decideIssuingAuthorization(db, auth(10_500, "AMAZON MKTPL"), NOW)).reason).toMatch(/merchant/);
    expect((await decideIssuingAuthorization(db, auth(25_000), NOW)).reason).toMatch(/per-charge/);
    expect((await decideIssuingAuthorization(db, auth(15_000), NOW)).reason).toMatch(/no matching order/);
    expect((await decideIssuingAuthorization(db, auth(100, "PRINTFUL", "ic_other"), NOW)).approve).toBe(false);
    expect((await handleIssuingAuthorizationRequest(db, f.api, auth(10_500), NOW)).approve).toBe(true);
    expect((await decideIssuingAuthorization(db, auth(10_500), NOW)).reason).toMatch(/no matching order/); // already used
    await db.controlSettings.create({ data: { id: "singleton", emergencyShutdown: true } });
    expect((await handleIssuingAuthorizationRequest(db, f.api, auth(50), NOW)).reason).toMatch(/pause/);
    expect(f.calls.filter((c) => c.startsWith("approve")).length).toBe(1);
    expect(f.calls.filter((c) => c.startsWith("decline")).length).toBe(1);
  });
});
