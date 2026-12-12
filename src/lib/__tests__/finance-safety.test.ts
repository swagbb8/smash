import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient, type PayoutSettings } from "@prisma/client";
import { ownerEarnings, type StripeFigures } from "../finance/earnings";
import { executeOwnerPayout, reconcileOwnerPayouts, type PayoutAccount, type StripePayoutApi } from "../finance/payouts";
import { balances, postEntry } from "../finance/ledger";
import { linesForTxn, syncStripeLedger, type BalanceTxn, type StripeLedgerClient } from "../finance/stripe-sync";
import { sweepCheckoutReservations } from "../payments/checkout-reservations";
import { supplierFunding, warnWalletRunway } from "../finance/wallet-forecast";

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "LedgerReviewItem","OwnerPayout","PayoutSettings","LedgerSyncState","JournalEntry","CheckoutReservation","Refund","AutomationAlert","AutomationSettings","OrderProfit","OrderEvent","SupplierOrder","OrderItem","Order","Supplier" RESTART IDENTITY CASCADE`);
});

const NOW = new Date("2026-12-14T12:00:00Z");
const MONEY: StripeFigures = { availableCents: 50_000, pendingCents: 0, openDisputesCents: 0 };

/** Books that check out: fresh complete sync, reconciled with no difference, fresh wallet. */
async function cleanBooks() {
  await db.automationSettings.create({ data: { id: "singleton", supplierReserveCents: 2000 } });
  await db.supplier.create({ data: { code: "cj", name: "CJ", kind: "API", connectionStatus: "CONNECTED", enabled: true, fundingType: "PREPAID_MANUAL_TOPUP", walletCents: 10_000, walletCheckedAt: new Date(NOW.getTime() - 60_000) } });
  await db.ledgerSyncState.create({ data: { key: "stripe:TEST", syncedAt: NOW, reconciledAt: NOW, diffPendingCents: 0, diffAvailableCents: 0 } });
}
const settings = (over: Partial<PayoutSettings> = {}) => db.payoutSettings.upsert({ where: { id: "singleton" }, create: { id: "singleton", minRetainedCents: 0, distributePct: 100, minPayoutCents: 100, maxPayoutCents: 100_000, ...over }, update: over });
const earn = async (now = NOW, opts = {}) => ownerEarnings(db, "TEST", MONEY, await settings(), now, opts);

describe("earnings are verified only when the books check out", () => {
  it("clean books are verified", async () => {
    await cleanBooks();
    expect(await earn()).toMatchObject({ verified: true, eligibleCents: 50_000 - 2_000 * 0 - 0 });
  });

  const order = () => db.order.create({ data: { number: `SM-${Math.random()}`, email: "a@b.c", status: "SUBMITTED_TO_SUPPLIER", subtotalCents: 1, totalCents: 1, shippingAddress: {} } as never });
  const cases: [string, () => Promise<unknown>, RegExp][] = [
    ["sync never ran", () => db.ledgerSyncState.deleteMany(), /not synced/],
    ["sync interrupted", () => db.ledgerSyncState.update({ where: { key: "stripe:TEST" }, data: { resumeAfter: "txn_x" } }), /not finished/],
    ["sync stale", () => db.ledgerSyncState.update({ where: { key: "stripe:TEST" }, data: { syncedAt: new Date(NOW.getTime() - 3 * 3600_000) } }), /last synced/],
    ["reconciliation stale", () => db.ledgerSyncState.update({ where: { key: "stripe:TEST" }, data: { reconciledAt: new Date(NOW.getTime() - 3 * 3600_000) } }), /not reconciled/],
    ["available differs", () => db.ledgerSyncState.update({ where: { key: "stripe:TEST" }, data: { diffAvailableCents: 1 } }), /differ from Stripe/],
    ["pending differs", () => db.ledgerSyncState.update({ where: { key: "stripe:TEST" }, data: { diffPendingCents: -5 } }), /differ from Stripe/],
    ["paid order missing", () => db.ledgerSyncState.update({ where: { key: "stripe:TEST" }, data: { missingOrders: 1 } }), /missing from the books/],
    ["transaction to review", () => db.ledgerReviewItem.create({ data: { mode: "TEST", externalId: "txn_r", reason: "x", amountCents: 1, currency: "usd" } }), /need(s)? review/],
    ["unknown supplier payment", async () => { const o = await order(); const s = await db.supplier.findFirstOrThrow(); await db.supplierOrder.create({ data: { orderId: o.id, supplierId: s.id, idempotencyKey: "u", status: "SUBMITTED", paymentStatus: "PAYMENT_UNKNOWN", costCents: 100 } }); }, /unknown outcome/],
    ["refund failed", async () => { const o = await order(); await db.refund.create({ data: { orderId: o.id, amountCents: 500, status: "FAILED" } }); }, /refund/],
    ["unmatched payment", () => postEntry(db, { mode: "TEST", source: "t", externalId: "u", occurredAt: NOW, memo: "", lines: [{ account: "stripe_pending", debit: 100 }, { account: "unmatched_receipts", credit: 100 }] }), /not yet matched/],
    ["stale wallet", () => db.supplier.updateMany({ data: { walletCheckedAt: new Date(NOW.getTime() - 3600_000) } }), /out of date/],
  ];
  for (const [name, breakIt, reason] of cases) {
    it(`blocks automatic payouts when: ${name}`, async () => {
      await cleanBooks();
      await breakIt();
      const e = await earn();
      expect(e.verified).toBe(false);
      expect(e.eligibleCents).toBe(0);
      expect(e.reasons.join("; ")).toMatch(reason);
    });
  }

  it("refreshes a stale wallet before working anything out", async () => {
    await cleanBooks();
    await db.supplier.updateMany({ data: { walletCheckedAt: new Date(NOW.getTime() - 3600_000) } });
    const e = await earn(NOW, { refreshWallets: () => db.supplier.updateMany({ data: { walletCheckedAt: NOW, walletCents: 20_000 } }) });
    expect(e.verified).toBe(true);
    expect(e.wallets[0].walletCents).toBe(20_000);
  });
});

function fakePayouts(opts: { account?: PayoutAccount; createThrows?: boolean; createStatus?: string } = {}) {
  const state = { creates: 0, status: opts.createStatus ?? "pending", listed: [] as { id: string; status: string; arrival_date: number; metadata: Record<string, string> }[] };
  const account: PayoutAccount = opts.account ?? { id: "acct_1", payouts_enabled: true, settings: { payouts: { schedule: { interval: "manual" } } }, external_accounts: { data: [{ id: "ba_1", currency: "usd", default_for_currency: true }] } };
  const api: StripePayoutApi = {
    accounts: { retrieveCurrent: async () => account },
    payouts: {
      create: async (p) => {
        state.creates++;
        const po = { id: `po_${state.creates}`, status: state.status, arrival_date: 1_765_800_000, metadata: p.metadata, destination: "ba_1" };
        state.listed.push(po);
        await new Promise((r) => setTimeout(r, 30));
        if (opts.createThrows) throw new Error("connection reset");
        return po;
      },
      retrieve: async (id) => ({ ...state.listed.find((x) => x.id === id)!, status: state.status }),
      list: async () => ({ data: state.listed.map((x) => ({ ...x, status: state.status })) }),
    },
  };
  return { api, state, account };
}
const authorized = (over: Partial<PayoutSettings> = {}) => settings({ enabled: true, authorizedAt: NOW, authorizedMode: "TEST", authorizedAccountId: "acct_1", authorizedDestination: "ba_1", ...over });
const run = (api: StripePayoutApi, over: { emergencyShutdown?: boolean; now?: Date; earnings?: () => ReturnType<typeof earn> } = {}) =>
  executeOwnerPayout(db, api, { mode: "TEST", emergencyShutdown: !!over.emergencyShutdown, now: over.now ?? NOW, earnings: over.earnings ?? (() => earn(over.now ?? NOW)) });

describe("owner payouts: only authorized, checked, once", () => {
  it("off, paused, wrong account, changed bank or wrong mode: nothing is created", async () => {
    await cleanBooks();
    const f = fakePayouts();
    await settings({ enabled: false });
    expect((await run(f.api)).created).toBe(false);
    await authorized();
    expect((await run(f.api, { emergencyShutdown: true })).blockers ?? []).toContain("Emergency pause is on");
    await authorized({ authorizedAccountId: "acct_other" });
    expect((await run(f.api)).blockers?.join()).toMatch(/Stripe account changed/);
    await authorized({ authorizedAccountId: "acct_1", authorizedDestination: "ba_old" });
    expect((await run(f.api)).blockers?.join()).toMatch(/bank on your Stripe account changed/);
    await authorized({ authorizedDestination: "ba_1", authorizedMode: "LIVE" });
    expect((await run(f.api)).blockers?.join()).toMatch(/Authorized for live mode/);
    expect(f.state.creates).toBe(0);
  });

  it("uses earnings worked out at the moment of paying", async () => {
    await cleanBooks();
    await authorized();
    const f = fakePayouts();
    let calls = 0;
    const r = await run(f.api, { earnings: async () => { calls++; return { ...(await earn()), verified: false, reasons: ["books changed"], eligibleCents: 0 }; } });
    expect(calls).toBe(1);
    expect(r.created).toBe(false);
    expect(f.state.creates).toBe(0);
  });

  it("parallel runs make one payout; an unfinished payout of any period blocks the next, even after changing frequency", async () => {
    await cleanBooks();
    await authorized();
    const f = fakePayouts();
    await Promise.all([run(f.api), run(f.api), run(f.api)]);
    expect(f.state.creates).toBe(1);
    await authorized({ frequency: "DAILY" });
    const r = await run(f.api, { now: new Date(NOW.getTime() + 2 * 86_400_000) });
    expect(r.blockers ?? []).toContain("An earlier payout is not finished yet");
    expect(f.state.creates).toBe(1);
  });

  it("a lost create response is never retried: it is found by its metadata, read-only, even with payouts switched off", async () => {
    await cleanBooks();
    await authorized({ stripePayoutGoesTo: "PERSONAL" });
    const f = fakePayouts({ createThrows: true, createStatus: "in_transit" });
    await run(f.api);
    const row = await db.ownerPayout.findFirstOrThrow();
    expect([row.status, row.stripePayoutId]).toEqual(["REQUESTED", null]);
    expect((await run(f.api, { now: new Date(NOW.getTime() + 2 * 86_400_000) })).created).toBe(false);
    await settings({ enabled: false });
    expect(await reconcileOwnerPayouts(db, f.api, NOW)).toMatchObject({ found: 1 });
    expect((await db.ownerPayout.findFirstOrThrow()).stripePayoutId).toBe("po_1");
    f.state.status = "paid";
    await reconcileOwnerPayouts(db, f.api, NOW);
    await reconcileOwnerPayouts(db, f.api, NOW);
    expect(f.state.creates).toBe(1);
    expect((await balances(db, "TEST")).owner_distributions).toBe(50_000);
  });

  it("a request Stripe never received is marked failed after a day, without creating anything", async () => {
    await cleanBooks();
    await db.ownerPayout.create({ data: { mode: "TEST", kind: "STRIPE_PAYOUT", amountCents: 100, idempotencyKey: "k", createdAt: new Date(NOW.getTime() - 25 * 3600_000) } });
    const f = fakePayouts();
    expect(await reconcileOwnerPayouts(db, f.api, NOW)).toMatchObject({ notCreated: 1 });
    expect(f.state.creates).toBe(0);
  });

  it("paid at once is booked; to the business bank it is a transfer, not money paid to the owner", async () => {
    await cleanBooks();
    await authorized({ stripePayoutGoesTo: "BUSINESS_BANK" });
    const f = fakePayouts({ createStatus: "paid" });
    await run(f.api);
    const row = await db.ownerPayout.findFirstOrThrow();
    expect(row.status).toBe("PAID");
    expect(row.ledgerPostedAt).not.toBeNull();
    expect((await balances(db, "TEST")).owner_distributions).toBe(0);
  });

  it("repairs a paid payout whose books were never written, and records a later bank return as a reversal", async () => {
    await cleanBooks();
    const f = fakePayouts({ createStatus: "paid" });
    f.state.listed.push({ id: "po_9", status: "paid", arrival_date: 1_765_800_000, metadata: {} });
    await db.ownerPayout.create({ data: { mode: "TEST", kind: "STRIPE_PAYOUT", amountCents: 7_000, idempotencyKey: "k9", stripePayoutId: "po_9", status: "PAID", destinationKind: "PERSONAL" } });
    await reconcileOwnerPayouts(db, f.api, NOW);
    await reconcileOwnerPayouts(db, f.api, NOW);
    expect((await balances(db, "TEST")).owner_distributions).toBe(7_000);
    f.state.status = "failed";
    await reconcileOwnerPayouts(db, f.api, NOW);
    const b = await balances(db, "TEST");
    expect(b.owner_distributions).toBe(0);
    expect(await db.journalEntry.count({ where: { source: { in: ["owner:payout", "owner:payout-reversal"] } } })).toBe(2); // original kept
  });
});

const tx = (id: string, category: string, amount: number, extra: Partial<BalanceTxn> = {}): BalanceTxn => ({ id, amount, fee: 0, net: amount, currency: "usd", created: 1_765_000_000, available_on: 1_765_200_000, status: "available", type: category, reporting_category: category, ...extra });
function stripeWith(all: BalanceTxn[]): StripeLedgerClient {
  return {
    balanceTransactions: { list: async (p) => (p.starting_after ? { data: [], has_more: false } : { data: all, has_more: false }) },
    balance: { retrieve: async () => ({ available: [{ amount: 0, currency: "usd" }], pending: [{ amount: 0, currency: "usd" }] }) },
  };
}

describe("tax and refunds in the books", () => {
  it("an unmatched payment is held, not revenue, then corrected into revenue and tax when its order appears", async () => {
    const pay = tx("txn_c", "charge", 10_800, { status: "pending", source: { id: "ch", payment_intent: "pi_9" } });
    await syncStripeLedger(db, stripeWith([pay]), "TEST", { now: NOW });
    let b = await balances(db, "TEST");
    expect([b.sales_revenue, b.unmatched_receipts]).toEqual([0, 10_800]);
    await db.order.create({ data: { number: "SM-T", email: "a@b.c", status: "PAID", subtotalCents: 10_000, taxCents: 800, totalCents: 10_800, shippingAddress: {}, stripePaymentIntent: "pi_9" } as never });
    await db.ledgerSyncState.update({ where: { key: "stripe:TEST" }, data: { syncedAt: null } });
    const r = await syncStripeLedger(db, stripeWith([pay]), "TEST", { now: NOW });
    expect(r.matched).toBe(1);
    b = await balances(db, "TEST");
    expect([b.sales_revenue, b.sales_tax_payable, b.unmatched_receipts]).toEqual([10_000, 800, 0]);
  });

  it("a refund gives back its share of sales tax, so tax owed is not overstated", async () => {
    await db.order.create({ data: { number: "SM-R", email: "a@b.c", status: "PAID", subtotalCents: 10_000, taxCents: 800, totalCents: 10_800, shippingAddress: {}, stripePaymentIntent: "pi_r" } as never });
    const src = { id: "ch", payment_intent: "pi_r" };
    await syncStripeLedger(db, stripeWith([tx("txn_p", "charge", 10_800, { source: src }), tx("txn_f", "refund", -5_400, { source: { id: "re", payment_intent: "pi_r" } })]), "TEST", { now: NOW });
    const b = await balances(db, "TEST");
    expect([b.sales_tax_payable, b.refunds]).toEqual([400, 5_000]);
  });

  it("other currencies and unknown categories go to the review queue; zero movements are skipped; pending refunds come out of pending", async () => {
    const r = await syncStripeLedger(db, stripeWith([
      tx("txn_eur", "charge", 500, { currency: "eur" }),
      tx("txn_new", "climate_order_purchase", -100),
      tx("txn_zero", "other_adjustment", 0),
    ]), "TEST", { now: NOW });
    expect([r.review, r.zero, r.booked]).toEqual([2, 1, 1]);
    expect(await db.ledgerReviewItem.count({ where: { resolvedAt: null } })).toBe(2);
    expect(linesForTxn(tx("p", "refund", -300, { status: "pending" }), { id: "o", taxCents: 0, totalCents: 300 }).lines).toContainEqual({ account: "stripe_pending", credit: 300 });
  });
});

describe("checkout holds survive a lost Stripe response", () => {
  async function hold(key: string, session: string | null) {
    const s = await db.supplier.create({ data: { code: `s-${key}`, name: "S", kind: "API", connectionStatus: "CONNECTED", enabled: true } });
    return db.checkoutReservation.create({ data: { checkoutKey: key, supplierId: s.id, supplierCostCents: 1_000, shippingCents: 100, expiresAt: new Date(NOW.getTime() - 60_000), stripeSessionId: session, createdAt: new Date(NOW.getTime() - 40 * 60_000) } });
  }
  const sessions = (list: { id: string; status: string; payment_status: string; metadata: Record<string, string> }[]) => ({
    checkout: { sessions: {
      retrieve: async (id: string) => ({ ...list.find((x) => x.id === id)!, expires_at: Math.floor(NOW.getTime() / 1000) + 900 }),
      list: async () => ({ data: list.map((x) => ({ ...x, expires_at: Math.floor(NOW.getTime() / 1000) + 900 })) }),
    } },
  });

  it("finds a session created but never recorded and keeps holding while it can still be paid", async () => {
    await hold("attempt-1", null);
    const r = await sweepCheckoutReservations(db, sessions([{ id: "cs_lost", status: "open", payment_status: "unpaid", metadata: { smash_checkout: "attempt-1" } }]), NOW);
    expect(r).toMatchObject({ released: 0, extended: 1 });
    expect((await db.checkoutReservation.findFirstOrThrow()).stripeSessionId).toBe("cs_lost");
  });

  it("releases only when Stripe has no session for the attempt", async () => {
    await hold("attempt-2", null);
    expect((await sweepCheckoutReservations(db, sessions([]), NOW)).released).toBe(1);
  });

  it("a paid session converts only once its order is recorded as paid", async () => {
    await hold("attempt-3", "cs_paid");
    const s = sessions([{ id: "cs_paid", status: "complete", payment_status: "paid", metadata: {} }]);
    expect(await sweepCheckoutReservations(db, s, NOW)).toMatchObject({ converted: 0, extended: 1 });
    await db.order.create({ data: { number: "SM-C", email: "a@b.c", status: "PAID", subtotalCents: 1, totalCents: 1, shippingAddress: {}, stripeSessionId: "cs_paid" } as never });
    await db.checkoutReservation.updateMany({ data: { expiresAt: new Date(NOW.getTime() - 1) } });
    expect(await sweepCheckoutReservations(db, s, NOW)).toMatchObject({ converted: 1 });
  });
});

describe("CJ wallet forecast", () => {
  async function history(paid: number, daysBack: number, cost = 2_000) {
    await db.automationSettings.create({ data: { id: "singleton", supplierReserveCents: 2000 } });
    const s = await db.supplier.create({ data: { code: "cj", name: "CJ", kind: "API", connectionStatus: "CONNECTED", enabled: true, fundingType: "PREPAID_MANUAL_TOPUP", walletCents: 30_000, walletCheckedAt: NOW } });
    for (let i = 0; i < paid; i++) {
      const o = await db.order.create({ data: { number: `SM-H${i}`, email: "a@b.c", status: "SHIPPED", subtotalCents: 1, totalCents: 1, shippingAddress: {} } as never });
      await db.supplierOrder.create({ data: { orderId: o.id, supplierId: s.id, idempotencyKey: `h${i}`, status: "SHIPPED", paymentStatus: "PAID", costCents: cost, paidAt: new Date(NOW.getTime() - (daysBack * (i + 1) / paid) * 86_400_000) } });
    }
    return s;
  }

  it("gives no forecast without enough history", async () => {
    await history(2, 3);
    const f = await supplierFunding(db, "cj", NOW);
    expect(f!.forecast).toBe(false);
    expect(f!.scenarios).toEqual([]);
    expect(f!.forecastNote).toMatch(/No forecast yet/);
  });

  it("forecasts conservatively, with growth and shock scenarios, and warns once when it is close", async () => {
    await history(14, 13.5); // $280 over 14 days, all within 14 days: highest average is the 14-day one ($20/day)
    const f = await supplierFunding(db, "cj", NOW);
    expect(f!.usableCents).toBe(30_000 - 2_000);
    expect(f!.scenarios.map((s) => s.days)).toEqual([14, 7, 2, Math.floor((28_000 - 6_000) / 2_000)]);
    expect(await warnWalletRunway(db, NOW)).toBeNull(); // 14 days is not critical
    await db.supplier.update({ where: { code: "cj" }, data: { walletCents: 10_000 } }); // usable 8000 -> 4 days
    expect(await warnWalletRunway(db, NOW)).toBe(4);
    await warnWalletRunway(db, NOW);
    expect(await db.automationAlert.count({ where: { dedupeKey: "wallet-runway:cj" } })).toBe(1);
  });
});
