import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { payDueSupplierOrders, refreshSupplierWallets, fulfillmentFundsShort } from "../automation/supplier-payments";
import { SupplierError, type SupplierAdapter, type SupplierOrderStatusView } from "../supplier/types";
import { CJAdapter } from "../supplier/cj/adapter";
import { CJClient } from "../supplier/cj/client";

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "JournalEntry","CheckoutReservation","AutomationAlert","OrderEvent","SupplierOrder","Order","Supplier","AutomationSettings","ControlSettings","FinanceConnection" RESTART IDENTITY CASCADE`);
});

type FakeOpts = { wallet?: number; paidAlready?: boolean; payThrows?: boolean | "refused" | "timeout"; paidAfterError?: boolean; statusLag?: number; payDelayMs?: number };
function fake(opts: FakeOpts) {
  const calls = { pay: 0, status: 0 };
  const paid = new Set<string>(opts.paidAlready ? ["*"] : []);
  let lag = 0;
  const a = {
    code: "cj",
    getBalance: async () => ({ availableCents: opts.wallet ?? 100_000 }),
    getOrderStatus: async (ext: string): Promise<SupplierOrderStatusView> => {
      calls.status++;
      if (lag > 0) { lag--; return { status: "UNPAID", paid: false }; }
      const p = paid.has("*") || paid.has(ext);
      return { status: p ? "UNSHIPPED" : "UNPAID", paid: p };
    },
    payOrder: async (ref: string) => {
      calls.pay++;
      if (opts.payDelayMs) await new Promise((r) => setTimeout(r, opts.payDelayMs));
      const ext = ref.replace("SHIP", "CJ");
      if (opts.payThrows === "refused") throw new SupplierError("CJ error 1600100 on payBalanceV2: balance not enough", "cj", false);
      if (opts.payThrows) {
        if (opts.paidAfterError) { paid.add(ext); lag = opts.statusLag ?? 0; }
        throw opts.payThrows === "timeout" ? new SupplierError("CJ did not answer within 20s", "cj", true) : new Error("timeout");
      }
      paid.add(ext);
    },
  } as unknown as SupplierAdapter;
  return { a, calls, adapters: new Map([["cj", a]]) };
}

let seq = 0;
async function addOrder(supplierId: string, costCents: number, extra: Record<string, unknown> = {}) {
  const n = ++seq;
  const o = await db.order.create({ data: { number: `SM-${n}`, email: "a@b.c", status: "SUBMITTED_TO_SUPPLIER", subtotalCents: 3000, totalCents: 3000, shippingAddress: {} } as never });
  return db.supplierOrder.create({ data: { orderId: o.id, supplierId, idempotencyKey: `${o.id}:cj`, status: "SUBMITTED", externalOrderId: `CJ${n}`, paymentRef: `SHIP${n}`, paymentStatus: "UNPAID", costCents, ...extra } });
}

async function setup(costCents = 1500, autoPay = true) {
  await db.automationSettings.create({ data: { id: "singleton", autoPaySupplierOrders: autoPay, supplierReserveCents: 2000, maxSpendPerOrderCents: 5000, maxSupplierSpendPerDayCents: 10000 } });
  const s = await db.supplier.create({ data: { code: "cj", name: "CJ", kind: "API", connectionStatus: "CONNECTED", enabled: true, fundingType: "PREPAID_MANUAL_TOPUP" } });
  return addOrder(s.id, costCents);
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

  it("after an error, checks the supplier first; a clear refusal is retried", async () => {
    await setup();
    const ok = fake({ payThrows: true, paidAfterError: true });
    expect((await payDueSupplierOrders(db, ok.adapters))[0]).toMatchObject({ outcome: "PAID", note: "confirmed after an error" });
    await db.$executeRawUnsafe(`TRUNCATE "JournalEntry","CheckoutReservation","AutomationAlert","OrderEvent","SupplierOrder","Order","Supplier","AutomationSettings","ControlSettings","FinanceConnection" RESTART IDENTITY CASCADE`);
    const so = await setup();
    const bad = fake({ payThrows: "refused" });
    expect((await payDueSupplierOrders(db, bad.adapters))[0].outcome).toBe("RETRY");
    expect((await db.supplierOrder.findUniqueOrThrow({ where: { id: so.id } })).paymentStatus).toBe("UNPAID");
  });

  it("a timeout is an unknown outcome: never paid again, reconciled read-only, then handed to the owner", async () => {
    const so = await setup();
    const t0 = new Date();
    const f = fake({ payThrows: "timeout" });
    expect((await payDueSupplierOrders(db, f.adapters, t0))[0].outcome).toBe("UNKNOWN");
    expect((await db.supplierOrder.findUniqueOrThrow({ where: { id: so.id } })).paymentStatus).toBe("PAYMENT_UNKNOWN");
    expect((await payDueSupplierOrders(db, f.adapters, new Date(t0.getTime() + 5 * 60_000)))[0].outcome).toBe("UNKNOWN");
    expect((await payDueSupplierOrders(db, f.adapters, new Date(t0.getTime() + 61 * 60_000)))[0]).toMatchObject({ outcome: "UNKNOWN", note: "owner asked to check" });
    const row = await db.supplierOrder.findUniqueOrThrow({ where: { id: so.id } });
    expect(row.paymentStatus).toBe("PAYMENT_UNKNOWN"); // still reserved
    expect(row.paymentEscalatedAt).not.toBeNull();
    await payDueSupplierOrders(db, f.adapters, new Date(t0.getTime() + 90 * 60_000));
    expect(f.calls.pay).toBe(1);
    expect(await db.automationAlert.count({ where: { dedupeKey: `pay-unknown:${so.id}` } })).toBe(1);
  });

  it("an escalated unknown payment still counts against the daily limit", async () => {
    const first = await setup(4500);
    const t0 = new Date();
    await payDueSupplierOrders(db, fake({ payThrows: "timeout" }).adapters, t0);
    await payDueSupplierOrders(db, fake({ payThrows: "timeout" }).adapters, new Date(t0.getTime() + 61 * 60_000)); // escalated
    await addOrder(first.supplierId, 3000, { paymentStatus: "PAID", paidAt: new Date(t0.getTime() + 61 * 60_000) }); // $30 paid today
    await addOrder(first.supplierId, 4000); // 45 unknown + 30 paid + 40 = 115 > 100
    const f = fake({});
    const out = await payDueSupplierOrders(db, f.adapters, new Date(t0.getTime() + 62 * 60_000));
    expect(out.find((o) => o.note === "daily supplier spend limit reached")).toBeTruthy();
    expect(f.calls.pay).toBe(0);
  });

  it("a cancelled customer order voids the supplier payment and is not owed", async () => {
    const so = await setup(1500);
    await db.order.update({ where: { id: so.orderId }, data: { status: "CANCELLED" } });
    await payDueSupplierOrders(db, fake({}).adapters);
    expect((await db.supplierOrder.findUniqueOrThrow({ where: { id: so.id } })).paymentStatus).toBe("VOID");
  });

  it("supplier takes the money but the response is lost: exactly one payment, settled by reconciliation", async () => {
    const so = await setup();
    const f = fake({ payThrows: "timeout", paidAfterError: true, statusLag: 1 });
    expect((await payDueSupplierOrders(db, f.adapters))[0].outcome).toBe("UNKNOWN");
    expect((await payDueSupplierOrders(db, f.adapters))[0]).toMatchObject({ outcome: "PAID", note: "confirmed by reconciliation" });
    expect(await payDueSupplierOrders(db, f.adapters)).toEqual([]);
    expect(f.calls.pay).toBe(1);
    expect((await db.supplierOrder.findUniqueOrThrow({ where: { id: so.id } })).paymentStatus).toBe("PAID");
  });

  it("a payment interrupted mid-call is not retried", async () => {
    const so = await setup();
    await db.$executeRawUnsafe(`UPDATE "SupplierOrder" SET "paymentStatus"='PAYING', "updatedAt"=now() - interval '20 minutes' WHERE id='${so.id}'`);
    const f = fake({});
    expect((await payDueSupplierOrders(db, f.adapters))[0].outcome).toBe("UNKNOWN");
    expect(f.calls.pay).toBe(0);
  });

  it("two workers paying different orders at once never exceed the daily limit", async () => {
    const first = await setup(3000);
    const supplierId = first.supplierId;
    await addOrder(supplierId, 3000);
    await addOrder(supplierId, 5000, { paymentStatus: "PAID", paidAt: new Date() }); // $50 already paid today; limit $100
    const f = fake({ payDelayMs: 150 });
    await Promise.all([payDueSupplierOrders(db, f.adapters), payDueSupplierOrders(db, f.adapters), payDueSupplierOrders(db, f.adapters)]);
    const paid = await db.supplierOrder.aggregate({ where: { paymentStatus: "PAID" }, _sum: { costCents: true } });
    expect(paid._sum.costCents).toBe(8000); // 50 + 30; a second 30 would make 110
    expect(f.calls.pay).toBe(1);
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
