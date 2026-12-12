import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { payDueSupplierOrders, refreshSupplierWallets, fulfillmentFundsShort } from "../automation/supplier-payments";
import type { SupplierAdapter, SupplierOrderStatusView } from "../supplier/types";
import { CJAdapter } from "../supplier/cj/adapter";
import { CJClient } from "../supplier/cj/client";

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "AutomationAlert","OrderEvent","SupplierOrder","Order","Supplier","AutomationSettings" RESTART IDENTITY CASCADE`);
});

function fake(opts: { wallet?: number; paidAlready?: boolean; payThrows?: boolean; paidAfterError?: boolean }) {
  const calls = { pay: 0, status: 0 };
  let paid = !!opts.paidAlready;
  const a = {
    code: "cj",
    getBalance: async () => ({ availableCents: opts.wallet ?? 100_000 }),
    getOrderStatus: async (): Promise<SupplierOrderStatusView> => { calls.status++; return { status: paid ? "UNSHIPPED" : "UNPAID", paid }; },
    payOrder: async () => { calls.pay++; if (opts.payThrows) { if (opts.paidAfterError) paid = true; throw new Error("timeout"); } paid = true; },
  } as unknown as SupplierAdapter;
  return { a, calls, adapters: new Map([["cj", a]]) };
}

async function setup(costCents = 1500, autoPay = true) {
  await db.automationSettings.create({ data: { id: "singleton", autoPaySupplierOrders: autoPay, supplierReserveCents: 2000, maxSpendPerOrderCents: 5000, maxSupplierSpendPerDayCents: 10000 } });
  const s = await db.supplier.create({ data: { code: "cj", name: "CJ", kind: "API", connectionStatus: "CONNECTED", enabled: true } });
  const o = await db.order.create({ data: { number: `SM-${costCents}`, email: "a@b.c", status: "SUBMITTED_TO_SUPPLIER", subtotalCents: 3000, totalCents: 3000, shippingAddress: {} } as never });
  return db.supplierOrder.create({ data: { orderId: o.id, supplierId: s.id, idempotencyKey: `${o.id}:cj`, status: "SUBMITTED", externalOrderId: "CJ1", paymentRef: "SHIP1", paymentStatus: "UNPAID", costCents } });
}

describe("automatic supplier payment", () => {
  it("does nothing while the owner has it switched off", async () => {
    await setup(1500, false);
    const f = fake({});
    expect(await payDueSupplierOrders(db, f.adapters)).toEqual([]);
    expect(f.calls.pay).toBe(0);
  });

  it("pays from the wallet once, and never twice", async () => {
    const so = await setup();
    const f = fake({});
    expect((await payDueSupplierOrders(db, f.adapters))[0].outcome).toBe("PAID");
    expect(await payDueSupplierOrders(db, f.adapters)).toEqual([]);
    expect(f.calls.pay).toBe(1);
    expect((await db.supplierOrder.findUniqueOrThrow({ where: { id: so.id } })).paymentStatus).toBe("PAID");
  });

  it("checks with the supplier first and does not pay an order that is already paid", async () => {
    await setup();
    const f = fake({ paidAlready: true });
    expect((await payDueSupplierOrders(db, f.adapters))[0].outcome).toBe("ALREADY_PAID");
    expect(f.calls.pay).toBe(0);
  });

  it("waits for funds when the wallet would drop below the reserve, and blocks checkout", async () => {
    const so = await setup(1500);
    const f = fake({ wallet: 3000 });
    expect((await payDueSupplierOrders(db, f.adapters))[0].outcome).toBe("AWAITING_FUNDS");
    expect(f.calls.pay).toBe(0);
    expect((await db.supplierOrder.findUniqueOrThrow({ where: { id: so.id } })).paymentStatus).toBe("AWAITING_FUNDS");
    expect(await db.automationAlert.count({ where: { kind: "supplier_wallet_low" } })).toBe(1);
    expect(await fulfillmentFundsShort(db)).toBe(true);
    await refreshSupplierWallets(db, fake({ wallet: 50_000 }).adapters);
    expect(await fulfillmentFundsShort(db)).toBe(false);
  });

  it("sends orders over the per-order limit to the owner", async () => {
    await setup(9000);
    const f = fake({});
    expect((await payDueSupplierOrders(db, f.adapters))[0].outcome).toBe("MANUAL");
    expect(f.calls.pay).toBe(0);
  });

  it("after an error, checks the supplier before deciding, and only retries if it really was not paid", async () => {
    await setup();
    const ok = fake({ payThrows: true, paidAfterError: true });
    expect((await payDueSupplierOrders(db, ok.adapters))[0]).toMatchObject({ outcome: "PAID", note: "confirmed after an error" });
    await db.$executeRawUnsafe(`TRUNCATE "AutomationAlert","OrderEvent","SupplierOrder","Order","Supplier","AutomationSettings" RESTART IDENTITY CASCADE`);
    const so = await setup();
    const bad = fake({ payThrows: true });
    expect((await payDueSupplierOrders(db, bad.adapters))[0].outcome).toBe("RETRY");
    expect((await db.supplierOrder.findUniqueOrThrow({ where: { id: so.id } })).paymentStatus).toBe("UNPAID");
  });
});

describe("CJ wallet, pay and order status calls", () => {
  it("reads the balance, pays by shipmentOrderId and maps order status", async () => {
    const token = { code: 200, result: true, data: { accessToken: "A", refreshToken: "R", accessTokenExpiryDate: new Date(Date.now() + 1e9).toISOString() } };
    const sent: { url: string; body?: string }[] = [];
    const res = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
    const fetchImpl = async (url: string, init?: { body?: string }) => {
      sent.push({ url, body: init?.body });
      if (url.includes("getAccessToken")) return res(token);
      if (url.includes("getBalance")) return res({ code: 200, result: true, data: { amount: 87.32, freezeAmount: 2 } });
      if (url.includes("payBalanceV2")) return res({ code: 200, result: true, data: null });
      if (url.includes("getOrderDetail")) return res({ code: 200, result: true, data: { orderStatus: "SHIPPED", trackNumber: "YT123", logisticName: "CJPacket Ordinary" } });
      return res({ code: 200, result: true, data: { orderId: "CJ9", shipmentOrderId: "S9", actualPayment: 4.2 } });
    };
    const a = new CJAdapter(new CJClient({ apiKey: "k", fetchImpl: fetchImpl as never, sleep: async () => {} }));
    expect(await a.getBalance()).toEqual({ availableCents: 8532 });
    await a.payOrder("S9");
    expect(JSON.parse(sent.find((s) => s.url.includes("payBalanceV2"))!.body!)).toEqual({ shipmentOrderId: "S9" });
    expect(await a.getOrderStatus("CJ9")).toMatchObject({ status: "SHIPPED", paid: true, trackingNumber: "YT123" });
    expect(await a.getTracking("CJ9")).toMatchObject({ status: "SHIPPED", trackingNumber: "YT123" });
    const created = await a.createOrder({ idempotencyKey: "k", orderNumber: "SM-1", shipping: { countryCode: "US", province: "IL", city: "Wheaton", address: "1 Main", zip: "60187", customerName: "A" }, items: [{ externalVariantId: "V", quantity: 1 }], shippingMethod: "Standard" });
    expect(created).toMatchObject({ externalOrderId: "CJ9", paymentRef: "S9", costCents: 420 });
  });
});
