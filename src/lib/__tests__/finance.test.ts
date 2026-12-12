import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient, type PayoutSettings } from "@prisma/client";
import { importFromSupplier } from "../automation/import";
import { reserveCheckoutFunding } from "../automation/supplier-payments";
import { convertReservations, holdForDelayedPayment, releaseReservations, sweepCheckoutReservations, bindReservations, checkoutWindow } from "../payments/checkout-reservations";
import { MockSupplier } from "../supplier/mock/adapter";
import { mockCatalog } from "../supplier/mock/catalog";
import { balances, postEntry, reconciledProfit, validateEntry } from "../finance/ledger";
import { linesForTxn, syncStripeLedger, type BalanceTxn, type StripeLedgerClient } from "../finance/stripe-sync";
import { ownerEarnings } from "../finance/earnings";
import { payoutPreview, periodKey, recordManualDistribution, refreshOwnerPayouts, runScheduledPayout, type StripePayoutApi } from "../finance/payouts";

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "OwnerPayout","PayoutSettings","LedgerSyncState","JournalEntry","CheckoutReservation","FulfillmentAssignment","AutomationAlert","AutomationSettings","OrderProfit","OrderEvent","SupplierOrder","OrderItem","Order","CartItem","Cart","SupplierVariant","SupplierListing","Variant","Product","Category","Supplier" RESTART IDENTITY CASCADE`);
});

describe("checkout funding reservations", () => {
  async function store(walletCents: number) {
    await db.automationSettings.create({ data: { id: "singleton", autoPaySupplierOrders: true, supplierReserveCents: 2000 } });
    await importFromSupplier(db, new MockSupplier(mockCatalog(10)), { pagesPerKeyword: 1, pageSize: 10 });
    const v = await db.variant.findFirstOrThrow({ where: { available: true, product: { published: true } }, orderBy: { id: "asc" } });
    const sv = await db.supplierVariant.findFirstOrThrow({ where: { variantId: v.id }, include: { listing: true } });
    const s = await db.supplier.update({ where: { code: "mock" }, data: { fundingType: "PREPAID_MANUAL_TOPUP", walletCents, walletCheckedAt: new Date() } });
    return { cart: [{ variantId: v.id, quantity: 1 }], unit: sv.costCents + sv.listing.shippingCents, supplierId: s.id };
  }
  const hold = new Date(Date.now() + 40 * 60_000);

  it("two customers at once, wallet funds only one: exactly one is reserved", async () => {
    const probe = await store(0);
    await db.supplier.update({ where: { id: probe.supplierId }, data: { walletCents: 2000 + probe.unit + Math.floor(probe.unit / 2) } }); // reserve + 1.5 orders
    // Two customers, repeated in parallel rounds so the transactions really overlap.
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => reserveCheckoutFunding(db, probe.cart, { checkoutKey: `cust-${i % 2 ? "a" : "b"}-${i}`, expiresAt: hold })));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await db.checkoutReservation.count({ where: { status: "ACTIVE" } })).toBe(1);
  });

  it("is idempotent per checkout and frees funds only when Stripe says the session cannot be paid", async () => {
    const { cart, unit, supplierId } = await store(0);
    await db.supplier.update({ where: { id: supplierId }, data: { walletCents: 2000 + unit } });
    expect((await reserveCheckoutFunding(db, cart, { checkoutKey: "k1", expiresAt: hold })).ok).toBe(true);
    expect((await reserveCheckoutFunding(db, cart, { checkoutKey: "k1", expiresAt: hold })).ok).toBe(true); // double click
    expect((await reserveCheckoutFunding(db, cart, { checkoutKey: "k2", expiresAt: hold })).ok).toBe(false); // wallet full
    await bindReservations(db, "k1", "cs_1", Math.floor(Date.now() / 1000) + 1800);
    expect(await releaseReservations(db, "cs_1", "checkout session expired")).toBe(1);
    expect((await reserveCheckoutFunding(db, cart, { checkoutKey: "k2", expiresAt: hold })).ok).toBe(true);
  });

  it("the sweeper asks Stripe: open sessions stay held, expired ones are freed, paid ones convert, delayed ones wait", async () => {
    const { cart, unit, supplierId } = await store(0);
    await db.supplier.update({ where: { id: supplierId }, data: { walletCents: 2000 + unit * 10 } });
    const past = new Date(Date.now() - 60_000);
    for (const k of ["open", "expired", "paid", "delayed", "never"]) await reserveCheckoutFunding(db, cart, { checkoutKey: k, expiresAt: past });
    for (const k of ["open", "expired", "paid", "delayed"]) await db.checkoutReservation.updateMany({ where: { checkoutKey: k }, data: { stripeSessionId: `cs_${k}`, expiresAt: past } });
    const status: Record<string, { status: string; payment_status: string }> = { cs_open: { status: "open", payment_status: "unpaid" }, cs_expired: { status: "expired", payment_status: "unpaid" }, cs_paid: { status: "complete", payment_status: "paid" }, cs_delayed: { status: "complete", payment_status: "unpaid" } };
    const stripe = { checkout: { sessions: { retrieve: async (id: string) => ({ ...status[id], expires_at: Math.floor(Date.now() / 1000) + 600 }) } } };
    expect(await sweepCheckoutReservations(db, stripe)).toEqual({ released: 2, converted: 1, extended: 2, waiting: 0 });
    const by = async (k: string) => (await db.checkoutReservation.findFirstOrThrow({ where: { checkoutKey: k } })).status;
    expect([await by("open"), await by("expired"), await by("paid"), await by("delayed"), await by("never")]).toEqual(["ACTIVE", "RELEASED", "CONVERTED", "ACTIVE", "RELEASED"]);
    // Without Stripe, nothing is released.
    await db.checkoutReservation.updateMany({ where: { checkoutKey: "open" }, data: { expiresAt: past } });
    expect((await sweepCheckoutReservations(db, null)).waiting).toBe(1);
  });

  it("webhook helpers convert on payment and hold a delayed payment", async () => {
    const { cart, unit, supplierId } = await store(0);
    await db.supplier.update({ where: { id: supplierId }, data: { walletCents: 2000 + unit * 3 } });
    await reserveCheckoutFunding(db, cart, { checkoutKey: "w", expiresAt: hold });
    await bindReservations(db, "w", "cs_w", Math.floor(Date.now() / 1000) + 1800);
    expect(await holdForDelayedPayment(db, "cs_w")).toBe(1);
    expect((await db.checkoutReservation.findFirstOrThrow({ where: { checkoutKey: "w" } })).expiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);
    expect(await convertReservations(db, "cs_w")).toBe(1);
  });

  it("checkout windows keep Stripe's 30 minute minimum and stable parameters", () => {
    const t = new Date("2026-12-12T10:29:59Z");
    const w = checkoutWindow(t);
    expect(w.expiresAtUnix * 1000 - t.getTime()).toBeGreaterThanOrEqual(30 * 60_000);
    expect(w.expiresAtUnix * 1000 - t.getTime()).toBeLessThanOrEqual(60 * 60_000);
    expect(checkoutWindow(new Date("2026-12-12T10:05:00Z")).expiresAtUnix).toBe(w.expiresAtUnix);
  });
});

describe("double-entry ledger", () => {
  it("rejects unbalanced or malformed entries and books each event once, keeping test and live apart", async () => {
    expect(() => validateEntry({ mode: "TEST", source: "x", externalId: "1", occurredAt: new Date(), memo: "", lines: [{ account: "bank", debit: 100 }, { account: "sales_revenue", credit: 99 }] })).toThrow(/does not balance/);
    expect(() => validateEntry({ mode: "TEST", source: "x", externalId: "1", occurredAt: new Date(), memo: "", lines: [{ account: "bank", debit: 1.5 }, { account: "sales_revenue", credit: 1.5 }] })).toThrow(/whole cents/);
    const e = { source: "x", externalId: "1", occurredAt: new Date(), memo: "sale", lines: [{ account: "bank" as const, debit: 500 }, { account: "sales_revenue" as const, credit: 500 }] };
    expect((await postEntry(db, { ...e, mode: "TEST" })).status).toBe("posted");
    expect((await postEntry(db, { ...e, mode: "TEST" })).status).toBe("duplicate");
    expect((await postEntry(db, { ...e, mode: "LIVE" })).status).toBe("posted");
    expect((await balances(db, "TEST")).sales_revenue).toBe(500);
    expect((await balances(db, "LIVE")).bank).toBe(500);
  });
});

const txn = (id: string, created: number, category: string, amount: number, fee: number, extra: Partial<BalanceTxn> = {}): BalanceTxn => ({
  id, amount, fee, net: amount - fee, currency: "usd", created, available_on: created + 2 * 86_400, status: "pending", type: category, reporting_category: category, ...extra,
});

function fakeStripe(all: BalanceTxn[], opts: { failOnPage?: number } = {}) {
  let calls = 0;
  const client: StripeLedgerClient & { pagesServed: () => number } = {
    pagesServed: () => calls,
    balanceTransactions: {
      list: async (p: Record<string, unknown>) => {
        calls++;
        if (opts.failOnPage && calls === opts.failOnPage) { opts.failOnPage = undefined; throw new Error("network"); }
        const gte = (p.created as { gte: number }).gte;
        const sorted = all.filter((t) => t.created >= gte).sort((a, b) => b.created - a.created);
        const start = p.starting_after ? sorted.findIndex((t) => t.id === p.starting_after) + 1 : 0;
        const data = sorted.slice(start, start + 2);
        return { data, has_more: start + 2 < sorted.length };
      },
    },
    balance: { retrieve: async () => ({ available: [{ amount: 0, currency: "usd" }], pending: [{ amount: 0, currency: "usd" }] }) },
  };
  return client;
}

describe("Stripe balance transactions into the ledger", () => {
  const t0 = 1_765_000_000;
  const history = [
    txn("txn_charge", t0, "charge", 10_000, 320),
    txn("txn_refund", t0 + 10, "refund", -2_000, 0, { status: "available" }),
    txn("txn_dispute", t0 + 20, "dispute", -1_500, 1_500, { status: "available" }),
    txn("txn_payout", t0 + 30, "payout", -3_000, 0, { status: "available" }),
    txn("txn_other", t0 + 40, "other_adjustment", 50, 0),
  ];

  it("every category balances, and a payout moves money to the bank without touching revenue or expenses", () => {
    for (const t of history) validateEntry({ mode: "TEST", source: "s", externalId: t.id, occurredAt: new Date(), memo: "", lines: linesForTxn(t, 500).lines });
    const payout = linesForTxn(history[3]).lines;
    expect(payout).toEqual([{ account: "stripe_available", credit: 3000 }, { account: "bank", debit: 3000 }]);
    expect(linesForTxn(history[0], 800).lines).toContainEqual({ account: "sales_tax_payable", credit: 800 });
    expect(linesForTxn(history[4]).counter).toBe("suspense");
  });

  it("syncs in pages, resumes after an interruption without duplicates, and books availability", async () => {
    const stripe = fakeStripe(history, { failOnPage: 2 });
    await expect(syncStripeLedger(db, stripe, "TEST", { now: new Date((t0 + 100) * 1000) })).rejects.toThrow("network");
    const state = await db.ledgerSyncState.findUniqueOrThrow({ where: { key: "stripe:TEST" } });
    expect(state.resumeAfter).toBe("txn_payout"); // first page (newest two) was booked and checkpointed
    const r = await syncStripeLedger(db, stripe, "TEST", { now: new Date((t0 + 3 * 86_400) * 1000) });
    expect(r.complete).toBe(true);
    expect(await db.journalEntry.count({ where: { source: "stripe:txn" } })).toBe(5);
    const again = await syncStripeLedger(db, stripe, "TEST", { now: new Date((t0 + 3 * 86_400) * 1000) });
    expect(again.booked).toBe(0);
    const b = await balances(db, "TEST");
    expect(b.sales_revenue).toBe(10_000);
    expect(b.bank).toBe(3_000);
    expect(b.processing_fees).toBe(320 + 1_500);
    expect(b.stripe_pending).toBe(0); // charge and adjustment became available
    expect(b.stripe_available).toBe(10_000 - 320 + 50 - 2_000 - 3_000 - 3_000);
    expect(reconciledProfit(b)).toBe(10_000 - 2_000 - 1_500 - 320 - 1_500);
    expect((await db.ledgerSyncState.findUniqueOrThrow({ where: { key: "stripe:TEST" } })).unmatched).toBe(1);
  });
});

describe("owner earnings and payouts", () => {
  const settings = (over: Partial<PayoutSettings> = {}) => db.payoutSettings.upsert({ where: { id: "singleton" }, create: { id: "singleton", ...over }, update: over });

  async function withMoney() {
    await db.automationSettings.create({ data: { id: "singleton", supplierReserveCents: 2000 } });
    const s = await db.supplier.create({ data: { code: "cj", name: "CJ", kind: "API", connectionStatus: "CONNECTED", enabled: true, fundingType: "PREPAID_MANUAL_TOPUP", walletCents: 5_000, walletCheckedAt: new Date() } });
    const o = await db.order.create({ data: { number: "SM-E1", email: "a@b.c", status: "SUBMITTED_TO_SUPPLIER", subtotalCents: 1, totalCents: 1, shippingAddress: {} } as never });
    await db.supplierOrder.create({ data: { orderId: o.id, supplierId: s.id, idempotencyKey: `${o.id}:cj`, status: "SUBMITTED", paymentStatus: "PAYMENT_UNKNOWN", costCents: 4_000 } });
    await postEntry(db, { mode: "TEST", source: "t", externalId: "tax", occurredAt: new Date(), memo: "", lines: [{ account: "stripe_available", debit: 700 }, { account: "sales_tax_payable", credit: 700 }] });
  }

  it("holds back each obligation once and reports unverified when Stripe cannot be read", async () => {
    await withMoney();
    const s = await settings({ minRetainedCents: 10_000, monthlyOperatingCents: 1_000, distributePct: 50, minPayoutCents: 100, maxPayoutCents: 1_000_000 });
    const e = await ownerEarnings(db, "TEST", { availableCents: 50_000, pendingCents: 9_000, openDisputesCents: 2_500 }, s);
    // wallet 5000 vs owed 4000 (unknown payment) + reserve 2000: top-up 1000. Supplier bills are not subtracted again.
    expect(Object.fromEntries(e.holds.map((h) => [h.label, h.cents]))).toMatchObject({ "Supplier wallet top-ups needed": 1_000, "Sales tax owed": 700, "Open disputes": 2_500, "Next month's running costs": 1_000, "Operating capital kept": 10_000 });
    expect(e.eligibleBeforeSplitCents).toBe(50_000 - 1_000 - 700 - 0 - 2_500 - 1_000 - 10_000);
    expect(e.eligibleCents).toBe(Math.floor(e.eligibleBeforeSplitCents / 2));
    const unverified = await ownerEarnings(db, "TEST", null, s);
    expect(unverified).toMatchObject({ verified: false, eligibleCents: 0 });
  });

  it("previews first, pays out once per period only when authorized on a manual schedule, and books it only when paid", async () => {
    await withMoney();
    const s0 = await settings({ minRetainedCents: 0, distributePct: 100, minPayoutCents: 100, maxPayoutCents: 20_000 });
    const now = new Date("2026-12-14T12:00:00Z");
    const e = await ownerEarnings(db, "TEST", { availableCents: 30_000, pendingCents: 0, openDisputesCents: 0 }, s0, now);
    const account = { payouts_enabled: true, settings: { payouts: { schedule: { interval: "manual" } } } };
    const created: string[] = [];
    let status = "in_transit";
    const stripe: StripePayoutApi = {
      accounts: { retrieveCurrent: async () => account },
      payouts: {
        create: async (p, o) => { created.push(o.idempotencyKey); return { id: "po_1", status: "pending", arrival_date: 1_765_800_000 }; },
        retrieve: async () => ({ id: "po_1", status, arrival_date: 1_765_800_000 }),
      },
    };
    expect((await payoutPreview(db, e, s0, account, now)).blockers).toContain("Automatic payouts are off");
    expect((await runScheduledPayout(db, stripe, e, s0, now)).created).toBe(false);
    const auto = { ...account, settings: { payouts: { schedule: { interval: "daily" } } } };
    const s1 = await settings({ enabled: true, authorizedAt: now });
    expect((await payoutPreview(db, e, s1, auto, now)).via).toBe("manual");
    expect(await runScheduledPayout(db, stripe, e, s1, now)).toMatchObject({ created: true, amountCents: 20_000 });
    expect(await runScheduledPayout(db, stripe, e, s1, new Date("2026-12-16T12:00:00Z"))).toMatchObject({ created: false });
    expect(created).toEqual([`owner-payout:TEST:${periodKey("WEEKLY", now)}`]);
    await refreshOwnerPayouts(db, stripe, now);
    expect((await balances(db, "TEST")).owner_distributions).toBe(0); // in transit is not paid
    status = "paid";
    await refreshOwnerPayouts(db, stripe, now);
    await refreshOwnerPayouts(db, stripe, now);
    expect((await balances(db, "TEST")).owner_distributions).toBe(20_000);
  });

  it("a manual distribution is booked when the owner confirms it", async () => {
    await recordManualDistribution(db, "LIVE", 12_345);
    const b = await balances(db, "LIVE");
    expect([b.owner_distributions, b.bank]).toEqual([12_345, -12_345]);
    await expect(recordManualDistribution(db, "LIVE", 0)).rejects.toThrow();
  });
});
