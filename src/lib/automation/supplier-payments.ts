import type { PrismaClient, SupplierPaymentStatus } from "@prisma/client";
import { SupplierError, type SupplierAdapter } from "../supplier/types";
import { getAutomationSettings } from "./limits";
import { raiseAlert } from "./alerts";
import { routeVariant } from "./fulfillment";
import { cardSourceAccount, postEntry, supplierPaymentEntry, type Account } from "../finance/ledger";
import { businessFunds } from "../finance/business-funds";
import { effectiveDailyCap, lockSpend, supplierSpendToday } from "./spend-policy";

/**
 * Pays supplier orders that were created unpaid (CJ payType=3) from the supplier's prepaid wallet.
 *
 * Off unless the owner switches on AutomationSettings.autoPaySupplierOrders. For each payment:
 *   1. Ask the supplier whether it is already paid (never pay twice).
 *   2. Per-order cap.
 *   3. Read the wallet.
 *   4. In one locked transaction: count today's paid supplier spend plus every in-flight reservation, check the daily
 *      cap and the wallet reserve, and claim the row as PAYING (the reservation). Two workers cannot both pass.
 *   5. Pay, outside any transaction.
 *   6. A clear refusal from the supplier is a failure and may be retried. A timeout, network error or crash leaves
 *      the outcome unknown: the row becomes PAYMENT_UNKNOWN, keeps its reservation, and is only ever reconciled
 *      read-only. It is never paid again automatically; after UNKNOWN_ESCALATE_MS the owner is asked to check, and it
 *      stays PAYMENT_UNKNOWN (still reserved) until the supplier reports it paid. Needing the owner is a flag
 *      (paymentEscalatedAt), not a change of payment state, so the money stays counted.
 */
export const MAX_PAYMENT_ATTEMPTS = 3;
const STALE_PAYING_MS = 10 * 60_000;
export const UNKNOWN_ESCALATE_MS = 60 * 60_000;
export const CJ_WALLET_URL = "https://www.cjdropshipping.com/my.html";

/** Payment states that still owe the supplier money (reserved, due, or waiting for the owner to pay it). */
export const OWED_STATUSES: SupplierPaymentStatus[] = ["UNPAID", "AWAITING_FUNDS", "PAYING", "PAYMENT_UNKNOWN", "MANUAL", "SUPPLIER_AUTOPAY"];
/** Postgres advisory lock key that serialises checkout funding reservations. */
const FUNDING_LOCK_KEY = 73_422_103;
/** Payment states that hold a reservation against the daily budget. */
const RESERVED_STATUSES: SupplierPaymentStatus[] = ["PAYING", "PAYMENT_UNKNOWN", "SUPPLIER_AUTOPAY"];
export const AUTOPAY_OVERDUE_MS = 36 * 3600_000; // CJ Auto Payment runs daily at the owner's time
const PREPAID = ["PREPAID_MANUAL_TOPUP", "PREPAID_AUTOMATIC_TOPUP"] as const;

export type PaymentOutcome = { supplierOrderId: string; outcome: "PAID" | "ALREADY_PAID" | "AWAITING_FUNDS" | "MANUAL" | "SKIPPED" | "RETRY" | "UNKNOWN"; note?: string };

const usd = (c: number) => `$${(c / 100).toFixed(2)}`;

async function sumCost(db: Pick<PrismaClient, "supplierOrder">, where: Parameters<PrismaClient["supplierOrder"]["aggregate"]>[0]["where"]) {
  return (await db.supplierOrder.aggregate({ where, _sum: { costCents: true } }))._sum.costCents ?? 0;
}

/** Reads each wallet-paid supplier's balance and stores it; alerts when it is below the reserve plus unpaid orders. */
export async function refreshSupplierWallets(db: PrismaClient, adapters: Map<string, SupplierAdapter>, now = new Date()) {
  const settings = await getAutomationSettings(db);
  const out: { code: string; walletCents: number | null; owedCents: number; short: boolean }[] = [];
  for (const a of adapters.values()) {
    if (!a.getBalance) continue;
    const supplier = await db.supplier.findUnique({ where: { code: a.code }, select: { id: true } });
    if (!supplier) continue;
    let walletCents: number | null = null;
    try {
      walletCents = (await a.getBalance()).availableCents;
      await db.supplier.update({ where: { id: supplier.id }, data: { walletCents, walletCheckedAt: now } });
    } catch { /* keep the last known balance; checkout treats it as stale once it ages out */ }
    const owedCents = await sumCost(db, { supplierId: supplier.id, paymentStatus: { in: OWED_STATUSES } });
    const short = walletCents !== null && walletCents - owedCents < settings.supplierReserveCents;
    if (short) {
      await raiseAlert(db, {
        kind: "supplier_wallet_low", dedupeKey: `wallet-low:${a.code}`, severity: "needs_attention",
        subject: `${a.code.toUpperCase()} wallet is low`,
        message: `Wallet ${usd(walletCents ?? 0)}, unpaid supplier orders ${usd(owedCents)}, reserve ${usd(settings.supplierReserveCents)}. Top up: ${CJ_WALLET_URL}`,
      }, now);
    }
    out.push({ code: a.code, walletCents, owedCents, short });
  }
  return out;
}

/**
 * Money the store has committed to a prepaid supplier that its wallet balance does not yet reflect:
 * supplier orders not yet paid (including in-flight reservations), supplier orders paid after the balance was read,
 * supplier orders being created, paid customer orders with no supplier order yet (counted in full against each
 * wallet, which is conservative when there is more than one), and active checkout reservations.
 */
type ReadDb = Pick<PrismaClient, "supplierOrder" | "orderItem" | "checkoutReservation">;
export async function walletObligations(db: ReadDb, supplierId: string, walletCheckedAt: Date, now: Date, exceptCheckoutKey?: string) {
  const owed = await sumCost(db, {
    supplierId,
    OR: [
      { paymentStatus: { in: OWED_STATUSES } },
      { paymentStatus: "PAID", paidAt: { gte: walletCheckedAt } },
      { paymentStatus: null, status: { in: ["PENDING", "FAILED"] }, flaggedAt: null },
    ],
  });
  const waiting = await db.orderItem.findMany({
    where: {
      order: {
        OR: [
          { status: { in: ["PAID", "AWAITING_APPROVAL"] }, supplierOrders: { none: {} } },
        ],
      },
    },
    select: { quantity: true, unitCostCents: true },
  });
  // Checkouts that may still be paid hold their supplier cost until Stripe says they cannot be.
  const held = await db.checkoutReservation.aggregate({
    where: { supplierId, status: "ACTIVE", ...(exceptCheckoutKey ? { checkoutKey: { not: exceptCheckoutKey } } : {}) },
    _sum: { supplierCostCents: true, shippingCents: true },
  });
  void now;
  return owed + waiting.reduce((n, i) => n + i.quantity * i.unitCostCents, 0) + (held._sum.supplierCostCents ?? 0) + (held._sum.shippingCents ?? 0);
}

export type FundingCheck = { ok: true } | { ok: false; supplierCode: string; reason: "missing" | "stale" | "short"; detail: string };
type PlanItem = { supplierId: string; code: string; walletCents: number; checkedAt: Date; costCents: number; shippingCents: number };
type FundingOpts = { loadAdapters?: () => Promise<Map<string, SupplierAdapter>>; now?: Date };

/**
 * Routes the cart and makes sure every prepaid supplier it needs has a fresh balance. A missing or stale balance is
 * never taken as enough money: a stale one is refreshed, and if that fails the cart cannot be funded.
 */
async function fundingPlan(db: PrismaClient, cart: { variantId: string; quantity: number }[], opts: FundingOpts): Promise<{ ok: true; items: PlanItem[] } | Extract<FundingCheck, { ok: false }>> {
  const now = opts.now ?? new Date();
  const settings = await getAutomationSettings(db);
  const need = new Map<string, { cost: number; ship: number }>();
  for (const line of cart) {
    const r = await routeVariant(db, line.variantId, line.quantity);
    if (!r) continue;
    const n = need.get(r.supplierId) ?? { cost: 0, ship: 0 };
    n.cost += r.costCents * line.quantity;
    n.ship += r.shippingCents * line.quantity;
    need.set(r.supplierId, n);
  }
  if (!need.size) return { ok: true, items: [] };
  const wallets = await db.supplier.findMany({ where: { id: { in: [...need.keys()] }, fundingType: { in: [...PREPAID] } } });
  let adapters: Map<string, SupplierAdapter> | null = null;
  const items: PlanItem[] = [];
  for (const s of wallets) {
    let walletCents = s.walletCents;
    let checkedAt = s.walletCheckedAt;
    if (walletCents === null || !checkedAt || now.getTime() - checkedAt.getTime() > settings.walletMaxAgeMinutes * 60_000) {
      try {
        adapters ??= opts.loadAdapters ? await opts.loadAdapters() : new Map();
        const a = adapters.get(s.code);
        if (!a?.getBalance) throw new Error("no balance reader");
        walletCents = (await a.getBalance()).availableCents;
        checkedAt = now;
        await db.supplier.update({ where: { id: s.id }, data: { walletCents, walletCheckedAt: now } });
      } catch {
        const reason = walletCents === null ? "missing" : "stale";
        return { ok: false, supplierCode: s.code, reason, detail: `${s.code.toUpperCase()} wallet balance is ${reason} and could not be refreshed` };
      }
    }
    const n = need.get(s.id)!;
    items.push({ supplierId: s.id, code: s.code, walletCents: walletCents!, checkedAt: checkedAt!, costCents: n.cost, shippingCents: n.ship });
  }
  return { ok: true, items };
}

async function shortAlert(db: PrismaClient, code: string, walletCents: number, obligations: number, reserveCents: number, now: Date) {
  await raiseAlert(db, {
    kind: "supplier_wallet_low", dedupeKey: `wallet-low:${code}`, severity: "needs_attention",
    subject: `${code.toUpperCase()} wallet is too low: checkout is paused for its products`,
    message: `Wallet ${usd(walletCents)}, already committed ${usd(obligations)}, reserve ${usd(reserveCents)}. Top up: ${CJ_WALLET_URL}`,
  }, now);
}

/** Read-only check (no reservation): can every prepaid supplier in this cart fund it right now? */
export async function checkFulfillmentFunding(db: PrismaClient, cart: { variantId: string; quantity: number }[], opts: FundingOpts = {}): Promise<FundingCheck> {
  const now = opts.now ?? new Date();
  const settings = await getAutomationSettings(db);
  if (!settings.autoPaySupplierOrders) return { ok: true };
  const plan = await fundingPlan(db, cart, opts);
  if (!plan.ok) return plan;
  for (const p of plan.items) {
    const obligations = await walletObligations(db, p.supplierId, p.checkedAt, now);
    const capacity = p.walletCents - obligations - settings.supplierReserveCents - p.costCents - p.shippingCents;
    if (capacity < 0) {
      await shortAlert(db, p.code, p.walletCents, obligations, settings.supplierReserveCents, now);
      return { ok: false, supplierCode: p.code, reason: "short", detail: `${p.code.toUpperCase()} wallet short by ${usd(-capacity)}` };
    }
  }
  return { ok: true };
}

/**
 * Holds supplier wallet funds for one checkout before its Stripe session is created. The capacity check and the
 * insert happen under one lock, so two customers cannot both be promised the last of the wallet. The same checkout
 * key is idempotent (a double click keeps one reservation). Expired reservations are released by the sweeper only
 * once Stripe confirms the session cannot be paid (payments/checkout-reservations.ts).
 */
export async function reserveCheckoutFunding(
  db: PrismaClient,
  cart: { variantId: string; quantity: number }[],
  r: FundingOpts & { checkoutKey: string; visitorId?: string | null; customerId?: string | null; expiresAt: Date },
): Promise<FundingCheck & { reservationIds?: string[] }> {
  const now = r.now ?? new Date();
  const settings = await getAutomationSettings(db);
  if (!settings.autoPaySupplierOrders) return { ok: true, reservationIds: [] };
  const plan = await fundingPlan(db, cart, r);
  if (!plan.ok) return plan;
  if (!plan.items.length) return { ok: true, reservationIds: [] };
  const result = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${FUNDING_LOCK_KEY})`;
    const existing = await tx.checkoutReservation.findMany({ where: { checkoutKey: r.checkoutKey } });
    if (existing.length && existing.every((e) => e.status !== "RELEASED")) return { ok: true as const, reservationIds: existing.map((e) => e.id) };
    for (const p of plan.items) {
      const obligations = await walletObligations(tx, p.supplierId, p.checkedAt, now, r.checkoutKey);
      const capacity = p.walletCents - obligations - settings.supplierReserveCents - p.costCents - p.shippingCents;
      if (capacity < 0) return { ok: false as const, p, obligations, capacity };
    }
    const ids: string[] = [];
    for (const p of plan.items) {
      const data = { visitorId: r.visitorId ?? null, customerId: r.customerId ?? null, supplierCostCents: p.costCents, shippingCents: p.shippingCents, status: "ACTIVE" as const, expiresAt: r.expiresAt, stripeSessionId: null, resolvedAt: null, note: null };
      const row = await tx.checkoutReservation.upsert({
        where: { checkoutKey_supplierId: { checkoutKey: r.checkoutKey, supplierId: p.supplierId } },
        create: { checkoutKey: r.checkoutKey, supplierId: p.supplierId, ...data },
        update: data,
        select: { id: true },
      });
      ids.push(row.id);
    }
    return { ok: true as const, reservationIds: ids };
  });
  if (!result.ok) {
    await shortAlert(db, result.p.code, result.p.walletCents, result.obligations, settings.supplierReserveCents, now);
    return { ok: false, supplierCode: result.p.code, reason: "short", detail: `${result.p.code.toUpperCase()} wallet short by ${usd(-result.capacity)}` };
  }
  return result;
}

/** For the owner dashboard: true when automatic payment is on and a prepaid wallet is unknown or cannot cover what is owed plus the reserve. */
export async function fulfillmentFundsShort(db: PrismaClient): Promise<boolean> {
  const settings = await getAutomationSettings(db);
  if (!settings.autoPaySupplierOrders) return false;
  const wallets = await db.supplier.findMany({ where: { enabled: true, fundingType: { in: [...PREPAID] } }, select: { id: true, walletCents: true } });
  for (const w of wallets) {
    if (w.walletCents === null) return true;
    const owed = await sumCost(db, { supplierId: w.id, paymentStatus: { in: OWED_STATUSES } });
    if (w.walletCents - owed < settings.supplierReserveCents) return true;
  }
  return false;
}

type Row = Awaited<ReturnType<typeof dueRows>>[number];
function dueRows(db: PrismaClient, now: Date) {
  return db.supplierOrder.findMany({
    where: {
      paymentRef: { not: null }, externalOrderId: { not: null },
      OR: [
        { paymentStatus: { in: ["UNPAID", "AWAITING_FUNDS", "PAYMENT_UNKNOWN", "SUPPLIER_AUTOPAY"] } },
        { paymentStatus: "PAYING", updatedAt: { lt: new Date(now.getTime() - STALE_PAYING_MS) } },
        // The owner may pay a MANUAL row in the supplier's site; notice it.
        { paymentStatus: "MANUAL", updatedAt: { gt: new Date(now.getTime() - 30 * 86_400_000) } },
      ],
    },
    include: { supplier: { select: { code: true } }, order: { select: { status: true, number: true } } },
    orderBy: { createdAt: "asc" },
    take: 25,
  });
}

async function markPaid(db: PrismaClient, so: Row, now: Date, how: string, paidFrom?: Account) {
  const paidAt = so.paidAt ?? now;
  await db.supplierOrder.update({ where: { id: so.id }, data: { paymentStatus: "PAID", paidAt, paymentError: null, paymentUnknownAt: null, paymentEscalatedAt: null } });
  await db.orderEvent.create({ data: { orderId: so.orderId, type: "SUPPLIER_PAID", message: `${so.supplier.code} paid ${usd(so.costCents)} (${how})` } });
  // Real supplier money is LIVE in the ledger whatever mode Stripe is in; the sandbox supplier is TEST.
  await postEntry(db, supplierPaymentEntry({ mode: so.supplier.code === "mock" ? "TEST" : "LIVE", supplierOrderId: so.id, supplierCode: so.supplier.code, orderId: so.orderId, costCents: so.costCents, shippingCents: so.shippingCents, paidAt, paidFrom }))
    .catch((e) => console.error("ledger: supplier payment not booked", (e as Error).message));
}

/** Read-only follow-up for a payment whose outcome is unknown (or an owner-handled MANUAL row). Never pays. */
async function reconcile(db: PrismaClient, a: SupplierAdapter, so: Row, now: Date): Promise<PaymentOutcome> {
  const st = await a.getOrderStatus!(so.externalOrderId!).catch(() => null);
  if (st?.paid) { await markPaid(db, so, now, "confirmed with the supplier"); return { supplierOrderId: so.id, outcome: "PAID", note: "confirmed by reconciliation" }; }
  if (so.paymentStatus === "MANUAL") return { supplierOrderId: so.id, outcome: "MANUAL" };
  if (so.paymentStatus === "PAYING") {
    // A worker stopped mid-payment. The call may have gone through, so this is now an unknown outcome, not a retry.
    await db.supplierOrder.update({ where: { id: so.id }, data: { paymentStatus: "PAYMENT_UNKNOWN", paymentUnknownAt: now, paymentError: "payment was interrupted; checking with the supplier" } });
    return { supplierOrderId: so.id, outcome: "UNKNOWN", note: "interrupted payment" };
  }
  const since = so.paymentUnknownAt ?? so.updatedAt;
  if (!so.paymentEscalatedAt && now.getTime() - since.getTime() > UNKNOWN_ESCALATE_MS) {
    // The owner is asked to check, but the payment stays PAYMENT_UNKNOWN and keeps its reservation until the supplier answers.
    await db.supplierOrder.update({ where: { id: so.id }, data: { paymentEscalatedAt: now, paymentError: `payment outcome still unknown after ${Math.round(UNKNOWN_ESCALATE_MS / 60_000)} minutes` } });
    await raiseAlert(db, {
      kind: "supplier_payment_manual", dedupeKey: `pay-unknown:${so.id}`, severity: "needs_attention",
      subject: `Order ${so.order.number}: check whether ${so.supplier.code.toUpperCase()} was paid`,
      message: `A ${usd(so.costCents)} payment may or may not have gone through. Open the order in ${so.supplier.code.toUpperCase()} (${CJ_WALLET_URL}). If it is unpaid, pay it there. SMASH will not pay it again by itself.`,
    }, now);
    return { supplierOrderId: so.id, outcome: "UNKNOWN", note: "owner asked to check" };
  }
  return { supplierOrderId: so.id, outcome: "UNKNOWN", note: st ? "supplier still shows unpaid" : "could not read the supplier's order status" };
}

/** Locked check of the shared daily cap and the wallet, then the claim. No network calls inside. */
async function reserve(db: PrismaClient, so: Row, wallet: number, walletReadAt: Date, settings: { maxSupplierSpendPerDayCents: number; supplierReserveCents: number }, now: Date) {
  return db.$transaction(async (tx) => {
    await lockSpend(tx);
    const controls = await tx.controlSettings.findUnique({ where: { id: "singleton" }, select: { dailySupplierSpendCapCents: true } });
    const cap = effectiveDailyCap(controls?.dailySupplierSpendCapCents, settings.maxSupplierSpendPerDayCents);
    // Every supplier's committed spend today, including card-billed orders and in-flight wallet payments.
    if ((await supplierSpendToday(tx, now)) + so.costCents > cap) return "OVER_DAILY" as const;
    // The balance may not yet show in-flight payments or ones made since it was read.
    const pendingHere = await sumCost(tx, { supplierId: so.supplierId, OR: [{ paymentStatus: { in: RESERVED_STATUSES } }, { paymentStatus: "PAID", paidAt: { gte: walletReadAt } }] });
    if (wallet - pendingHere - so.costCents < settings.supplierReserveCents) return "FUNDS" as const;
    const c = await tx.supplierOrder.updateMany({ where: { id: so.id, paymentStatus: so.paymentStatus!, updatedAt: so.updatedAt }, data: { paymentStatus: "PAYING", paymentReservedAt: now } });
    return c.count === 1 ? ("OK" as const) : ("TAKEN" as const);
  });
}

/**
 * CJ Auto Payment path. SMASH never pays these itself: it adds an order to CJ's cart only after the order passes the
 * per-order cap, the shared daily limit (under the spending lock) and a funding check (CJ wallet balance, or verified
 * business money when CJ's bound card pays), and marks it SUPPLIER_AUTOPAY (reserved). CJ's own Auto Payment, set in
 * My CJ, then pays cart orders at the owner's scheduled time. SMASH watches CJ's status and books the payment when CJ
 * shows it paid; if it is still unpaid long after the daily run the owner is told.
 */
async function viaSupplierAutopay(db: PrismaClient, a: SupplierAdapter, so: Row, settings: Awaited<ReturnType<typeof getAutomationSettings>>, now: Date): Promise<PaymentOutcome> {
  const fromCard = settings.cjAutoPaySource === "CARD";
  const paidFrom: Account = fromCard ? cardSourceAccount(settings.supplierCardSource) : "cj_wallet";
  const st = await a.getOrderStatus!(so.externalOrderId!).catch(() => null);
  if (st?.paid) { await markPaid(db, so, now, fromCard ? "by CJ Auto Payment with the card bound in CJ" : "by CJ Auto Payment from the wallet", paidFrom); return { supplierOrderId: so.id, outcome: "PAID", note: "paid by CJ Auto Payment" }; }
  if (so.paymentStatus === "SUPPLIER_AUTOPAY") {
    if (so.cartQueuedAt && now.getTime() - so.cartQueuedAt.getTime() > AUTOPAY_OVERDUE_MS) {
      await raiseAlert(db, { kind: "supplier_payment_manual", dedupeKey: `autopay-late:${so.id}`, severity: "needs_attention", subject: `CJ Auto Payment has not paid order ${so.order.number}`, message: `It has been in your CJ cart for over a day. Check Auto Payment in My CJ (Settings, Account Security) and the ${fromCard ? "card bound there" : "wallet balance"}. SMASH will not pay it a second way.` }, now);
    }
    return { supplierOrderId: so.id, outcome: "UNKNOWN", note: "waiting for CJ Auto Payment" };
  }
  if (["REFUNDED", "CANCELLED"].includes(so.order.status)) {
    await db.supplierOrder.update({ where: { id: so.id }, data: { paymentStatus: "VOID", paymentError: `customer order is ${so.order.status}; not sent to CJ's cart` } });
    return { supplierOrderId: so.id, outcome: "SKIPPED", note: "customer order cancelled" };
  }
  if (so.costCents > settings.maxSpendPerOrderCents) {
    await db.supplierOrder.update({ where: { id: so.id }, data: { paymentStatus: "MANUAL", paymentError: `cost ${usd(so.costCents)} is over the per-order limit` } });
    return { supplierOrderId: so.id, outcome: "MANUAL", note: "over per-order limit" };
  }
  let wallet: number | null = null;
  if (!fromCard) { try { wallet = (await a.getBalance!()).availableCents; } catch { return { supplierOrderId: so.id, outcome: "RETRY", note: "could not read the wallet" }; } }
  const r = await db.$transaction(async (tx) => {
    await lockSpend(tx);
    const controls = await tx.controlSettings.findUnique({ where: { id: "singleton" }, select: { dailySupplierSpendCapCents: true } });
    if ((await supplierSpendToday(tx, now)) + so.costCents > effectiveDailyCap(controls?.dailySupplierSpendCapCents, settings.maxSupplierSpendPerDayCents)) return "OVER_DAILY" as const;
    if (fromCard) {
      const f = await businessFunds(tx, "LIVE", { costCents: so.costCents, now });
      if (!f.ok) return "FUNDS" as const;
    } else {
      const pendingHere = await sumCost(tx, { supplierId: so.supplierId, paymentStatus: { in: RESERVED_STATUSES } });
      if (wallet! - pendingHere - so.costCents < settings.supplierReserveCents) return "FUNDS" as const;
    }
    const c = await tx.supplierOrder.updateMany({ where: { id: so.id, paymentStatus: so.paymentStatus!, updatedAt: so.updatedAt }, data: { paymentStatus: "SUPPLIER_AUTOPAY", paymentReservedAt: now, cartQueuedAt: now } });
    return c.count === 1 ? ("OK" as const) : ("TAKEN" as const);
  });
  if (r === "OVER_DAILY") return { supplierOrderId: so.id, outcome: "SKIPPED", note: "daily supplier spend limit reached" };
  if (r === "TAKEN") return { supplierOrderId: so.id, outcome: "SKIPPED", note: "another worker has it" };
  if (r === "FUNDS") {
    await db.supplierOrder.update({ where: { id: so.id }, data: { paymentStatus: "AWAITING_FUNDS" } });
    return { supplierOrderId: so.id, outcome: "AWAITING_FUNDS" };
  }
  try {
    const res = await a.addToCart!([so.externalOrderId!]);
    if (res.intercepted.includes(so.externalOrderId!) || !res.added.includes(so.externalOrderId!)) {
      await db.supplierOrder.update({ where: { id: so.id }, data: { paymentStatus: "UNPAID", cartQueuedAt: null, paymentError: "CJ did not accept the order into the cart" } });
      await raiseAlert(db, { kind: "supplier_payment_manual", dedupeKey: `cart-refused:${so.id}`, severity: "needs_attention", subject: `CJ held order ${so.order.number} out of the cart`, message: "Check the order in My CJ. SMASH will try again on the next run." }, now);
      return { supplierOrderId: so.id, outcome: "RETRY", note: "CJ intercepted the order" };
    }
    return { supplierOrderId: so.id, outcome: "UNKNOWN", note: "in CJ's cart for Auto Payment" };
  } catch (e) {
    // It may or may not be in the cart now; it stays reserved and CJ's status decides.
    if (e instanceof SupplierError && !e.retryable) {
      await db.supplierOrder.update({ where: { id: so.id }, data: { paymentStatus: "UNPAID", cartQueuedAt: null, paymentError: (e as Error).message.slice(0, 300) } });
      return { supplierOrderId: so.id, outcome: "RETRY", note: (e as Error).message };
    }
    return { supplierOrderId: so.id, outcome: "UNKNOWN", note: "cart request outcome unknown; watching CJ's status" };
  }
}

export async function payDueSupplierOrders(db: PrismaClient, adapters: Map<string, SupplierAdapter>, now = new Date()): Promise<PaymentOutcome[]> {
  const settings = await getAutomationSettings(db);
  // Manual mode: no supplier payment is made without the owner.
  if (!settings.autoPaySupplierOrders || settings.fundingMode === "MANUAL") return [];
  const out: PaymentOutcome[] = [];
  for (const so of await dueRows(db, now)) {
    const a = adapters.get(so.supplier.code);
    if (!a?.payOrder || !a.getOrderStatus) { out.push({ supplierOrderId: so.id, outcome: "SKIPPED", note: "supplier cannot be paid automatically" }); continue; }
    if ((so.paymentStatus === "UNPAID" || so.paymentStatus === "AWAITING_FUNDS") && (await import("../payments/disputes").then((m) => m.hasOpenDispute(db, so.orderId)))) {
      out.push({ supplierOrderId: so.id, outcome: "SKIPPED", note: "chargeback open on the customer order; not paying the supplier" });
      continue;
    }
    if (settings.cjPaymentPath === "CJ_AUTO_PAY" && so.supplier.code === "cj" && a.addToCart && (so.paymentStatus === "UNPAID" || so.paymentStatus === "AWAITING_FUNDS" || so.paymentStatus === "SUPPLIER_AUTOPAY")) {
      out.push(await viaSupplierAutopay(db, a, so, settings, now));
      continue;
    }
    if (so.paymentStatus === "SUPPLIER_AUTOPAY") { out.push(await viaSupplierAutopay(db, a, so, settings, now)); continue; }
    if (so.paymentStatus === "PAYMENT_UNKNOWN" || so.paymentStatus === "PAYING" || so.paymentStatus === "MANUAL") { out.push(await reconcile(db, a, so, now)); continue; }
    if (["REFUNDED", "CANCELLED"].includes(so.order.status)) {
      await db.supplierOrder.update({ where: { id: so.id }, data: { paymentStatus: "VOID", paymentError: `customer order is ${so.order.status}; not paying the supplier` } });
      out.push({ supplierOrderId: so.id, outcome: "SKIPPED", note: "customer order cancelled" });
      continue;
    }

    const before = await a.getOrderStatus(so.externalOrderId!).catch(() => null);
    if (before?.paid) { await markPaid(db, so, now, "already paid at the supplier"); out.push({ supplierOrderId: so.id, outcome: "ALREADY_PAID" }); continue; }
    if (!before) { out.push({ supplierOrderId: so.id, outcome: "RETRY", note: "could not read the supplier's order status" }); continue; }

    if (so.costCents > settings.maxSpendPerOrderCents) {
      await db.supplierOrder.update({ where: { id: so.id }, data: { paymentStatus: "MANUAL", paymentError: `cost ${usd(so.costCents)} is over the per-order limit` } });
      await raiseAlert(db, { kind: "supplier_payment_manual", dedupeKey: `pay-manual:${so.id}`, severity: "needs_attention", subject: `Order ${so.order.number}: pay the supplier yourself`, message: `Supplier cost is over your per-order auto-pay limit. Pay it in the supplier's site or raise the limit.` }, now);
      out.push({ supplierOrderId: so.id, outcome: "MANUAL", note: "over per-order limit" });
      continue;
    }

    const walletReadAt = new Date();
    let wallet: number;
    try { wallet = (await a.getBalance!()).availableCents; } catch { out.push({ supplierOrderId: so.id, outcome: "RETRY", note: "could not read the wallet" }); continue; }
    await db.supplier.update({ where: { id: so.supplierId }, data: { walletCents: wallet, walletCheckedAt: walletReadAt } });

    const r = await reserve(db, so, wallet, walletReadAt, settings, now);
    if (r === "OVER_DAILY") { out.push({ supplierOrderId: so.id, outcome: "SKIPPED", note: "daily supplier spend limit reached" }); continue; }
    if (r === "TAKEN") { out.push({ supplierOrderId: so.id, outcome: "SKIPPED", note: "another worker has it" }); continue; }
    if (r === "FUNDS") {
      await db.supplierOrder.update({ where: { id: so.id }, data: { paymentStatus: "AWAITING_FUNDS", paymentError: null } });
      await raiseAlert(db, { kind: "supplier_wallet_low", dedupeKey: `wallet-low:${so.supplier.code}`, severity: "needs_attention", subject: `${so.supplier.code.toUpperCase()} wallet is too low to pay orders`, message: `Wallet ${usd(wallet)}; order ${so.order.number} needs ${usd(so.costCents)} and the reserve is ${usd(settings.supplierReserveCents)}. Top up: ${CJ_WALLET_URL}` }, now);
      out.push({ supplierOrderId: so.id, outcome: "AWAITING_FUNDS" });
      continue;
    }

    try {
      await a.payOrder(so.paymentRef!);
      await markPaid(db, so, now, "from the wallet");
      out.push({ supplierOrderId: so.id, outcome: "PAID" });
    } catch (e) {
      const msg = (e as Error).message.slice(0, 300);
      const after = await a.getOrderStatus(so.externalOrderId!).catch(() => null);
      if (after?.paid) { await markPaid(db, so, now, "confirmed after an error"); out.push({ supplierOrderId: so.id, outcome: "PAID", note: "confirmed after an error" }); continue; }
      // Only a clear refusal from the supplier means the money did not move. Anything else might have charged.
      const definite = e instanceof SupplierError && !e.retryable;
      if (!definite) {
        await db.supplierOrder.update({ where: { id: so.id }, data: { paymentStatus: "PAYMENT_UNKNOWN", paymentUnknownAt: now, paymentError: msg } });
        out.push({ supplierOrderId: so.id, outcome: "UNKNOWN", note: msg });
        continue;
      }
      const attempts = so.paymentAttempts + 1;
      const giveUp = attempts >= MAX_PAYMENT_ATTEMPTS;
      await db.supplierOrder.update({ where: { id: so.id }, data: { paymentStatus: giveUp ? "MANUAL" : "UNPAID", paymentAttempts: attempts, paymentError: msg } });
      if (giveUp) await raiseAlert(db, { kind: "supplier_payment_manual", dedupeKey: `pay-manual:${so.id}`, severity: "needs_attention", subject: `Order ${so.order.number}: supplier payment failed`, message: `${msg}. Pay it in the supplier's site after checking it isn't already paid.` }, now);
      out.push({ supplierOrderId: so.id, outcome: giveUp ? "MANUAL" : "RETRY", note: msg });
    }
  }
  return out;
}
