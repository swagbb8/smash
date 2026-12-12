import type { PrismaClient, SupplierPaymentStatus } from "@prisma/client";
import { SupplierError, type SupplierAdapter } from "../supplier/types";
import { getAutomationSettings } from "./limits";
import { raiseAlert } from "./alerts";
import { routeVariant } from "./fulfillment";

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
 *      read-only. It is never paid again automatically; after UNKNOWN_ESCALATE_MS the owner is asked to check.
 */
export const MAX_PAYMENT_ATTEMPTS = 3;
const STALE_PAYING_MS = 10 * 60_000;
export const UNKNOWN_ESCALATE_MS = 60 * 60_000;
/** Postgres advisory lock key that serialises supplier-spend reservations. */
const SPEND_LOCK_KEY = 73_422_101;
export const CJ_WALLET_URL = "https://www.cjdropshipping.com/my.html";

/** Payment states that still owe the supplier money (reserved or due). */
export const OWED_STATUSES: SupplierPaymentStatus[] = ["UNPAID", "AWAITING_FUNDS", "PAYING", "PAYMENT_UNKNOWN"];
/** Payment states that hold a reservation against the daily budget. */
const RESERVED_STATUSES: SupplierPaymentStatus[] = ["PAYING", "PAYMENT_UNKNOWN"];
const PREPAID = ["PREPAID_MANUAL_TOPUP", "PREPAID_AUTOMATIC_TOPUP"] as const;

export type PaymentOutcome = { supplierOrderId: string; outcome: "PAID" | "ALREADY_PAID" | "AWAITING_FUNDS" | "MANUAL" | "SKIPPED" | "RETRY" | "UNKNOWN"; note?: string };

function startOfDay(now: Date) { const d = new Date(now); d.setUTCHours(0, 0, 0, 0); return d; }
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
 * supplier orders being created, and paid or pending customer orders with no supplier order yet (counted in full
 * against each wallet, which is conservative when there is more than one).
 */
async function walletObligations(db: PrismaClient, supplierId: string, walletCheckedAt: Date, now: Date) {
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
          { status: "PENDING_PAYMENT", createdAt: { gte: new Date(now.getTime() - 60 * 60_000) } },
        ],
      },
    },
    select: { quantity: true, unitCostCents: true },
  });
  return owed + waiting.reduce((n, i) => n + i.quantity * i.unitCostCents, 0);
}

export type FundingCheck = { ok: true } | { ok: false; supplierCode: string; reason: "missing" | "stale" | "short"; detail: string };

/**
 * Before a customer pays: can every prepaid supplier in this cart fund it? A missing or stale balance is never taken
 * as enough money: a stale one is refreshed first, and if that fails checkout waits. Only applies while automatic
 * supplier payment is on.
 */
export async function checkFulfillmentFunding(
  db: PrismaClient,
  cart: { variantId: string; quantity: number }[],
  opts: { loadAdapters?: () => Promise<Map<string, SupplierAdapter>>; now?: Date } = {},
): Promise<FundingCheck> {
  const now = opts.now ?? new Date();
  const settings = await getAutomationSettings(db);
  if (!settings.autoPaySupplierOrders) return { ok: true };

  const need = new Map<string, number>(); // supplierId -> this cart's supplier cost
  for (const line of cart) {
    const r = await routeVariant(db, line.variantId, line.quantity);
    if (r) need.set(r.supplierId, (need.get(r.supplierId) ?? 0) + (r.costCents + r.shippingCents) * line.quantity);
  }
  if (!need.size) return { ok: true };
  const wallets = await db.supplier.findMany({ where: { id: { in: [...need.keys()] }, fundingType: { in: [...PREPAID] } } });
  let adapters: Map<string, SupplierAdapter> | null = null;

  for (const s of wallets) {
    let walletCents = s.walletCents;
    let checkedAt = s.walletCheckedAt;
    const maxAge = settings.walletMaxAgeMinutes * 60_000;
    if (walletCents === null || !checkedAt || now.getTime() - checkedAt.getTime() > maxAge) {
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
    const obligations = await walletObligations(db, s.id, checkedAt!, now);
    const capacity = walletCents! - obligations - settings.supplierReserveCents - need.get(s.id)!;
    if (capacity < 0) {
      await raiseAlert(db, {
        kind: "supplier_wallet_low", dedupeKey: `wallet-low:${s.code}`, severity: "needs_attention",
        subject: `${s.code.toUpperCase()} wallet is too low: checkout is paused for its products`,
        message: `Wallet ${usd(walletCents!)}, already committed ${usd(obligations)}, reserve ${usd(settings.supplierReserveCents)}. Top up: ${CJ_WALLET_URL}`,
      }, now);
      return { ok: false, supplierCode: s.code, reason: "short", detail: `${s.code.toUpperCase()} wallet short by ${usd(-capacity)}` };
    }
  }
  return { ok: true };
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
        { paymentStatus: { in: ["UNPAID", "AWAITING_FUNDS", "PAYMENT_UNKNOWN"] } },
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

async function markPaid(db: PrismaClient, so: Row, now: Date, how: string) {
  await db.supplierOrder.update({ where: { id: so.id }, data: { paymentStatus: "PAID", paidAt: so.paidAt ?? now, paymentError: null, paymentUnknownAt: null } });
  await db.orderEvent.create({ data: { orderId: so.orderId, type: "SUPPLIER_PAID", message: `${so.supplier.code} paid ${usd(so.costCents)} (${how})` } });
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
  if (now.getTime() - since.getTime() > UNKNOWN_ESCALATE_MS) {
    await db.supplierOrder.update({ where: { id: so.id }, data: { paymentStatus: "MANUAL", paymentError: `payment outcome still unknown after ${Math.round(UNKNOWN_ESCALATE_MS / 60_000)} minutes` } });
    await raiseAlert(db, {
      kind: "supplier_payment_manual", dedupeKey: `pay-unknown:${so.id}`, severity: "needs_attention",
      subject: `Order ${so.order.number}: check whether ${so.supplier.code.toUpperCase()} was paid`,
      message: `A ${usd(so.costCents)} payment may or may not have gone through. Open the order in ${so.supplier.code.toUpperCase()} (${CJ_WALLET_URL}). If it is unpaid, pay it there. SMASH will not pay it again by itself.`,
    }, now);
    return { supplierOrderId: so.id, outcome: "MANUAL", note: "unknown outcome escalated" };
  }
  return { supplierOrderId: so.id, outcome: "UNKNOWN", note: st ? "supplier still shows unpaid" : "could not read the supplier's order status" };
}

/** Locked check of the daily cap and the wallet, then the claim. No network calls inside. */
async function reserve(db: PrismaClient, so: Row, wallet: number, walletReadAt: Date, settings: { maxSupplierSpendPerDayCents: number; supplierReserveCents: number }, now: Date) {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SPEND_LOCK_KEY})`;
    const paidToday = await sumCost(tx, { paymentStatus: "PAID", paidAt: { gte: startOfDay(now) } });
    const reservedAll = await sumCost(tx, { paymentStatus: { in: RESERVED_STATUSES } });
    if (paidToday + reservedAll + so.costCents > settings.maxSupplierSpendPerDayCents) return "OVER_DAILY" as const;
    // The balance may not yet show in-flight payments or ones made since it was read.
    const pendingHere = await sumCost(tx, { supplierId: so.supplierId, OR: [{ paymentStatus: { in: RESERVED_STATUSES } }, { paymentStatus: "PAID", paidAt: { gte: walletReadAt } }] });
    if (wallet - pendingHere - so.costCents < settings.supplierReserveCents) return "FUNDS" as const;
    const c = await tx.supplierOrder.updateMany({ where: { id: so.id, paymentStatus: so.paymentStatus!, updatedAt: so.updatedAt }, data: { paymentStatus: "PAYING", paymentReservedAt: now } });
    return c.count === 1 ? ("OK" as const) : ("TAKEN" as const);
  });
}

export async function payDueSupplierOrders(db: PrismaClient, adapters: Map<string, SupplierAdapter>, now = new Date()): Promise<PaymentOutcome[]> {
  const settings = await getAutomationSettings(db);
  if (!settings.autoPaySupplierOrders) return [];
  const out: PaymentOutcome[] = [];
  for (const so of await dueRows(db, now)) {
    const a = adapters.get(so.supplier.code);
    if (!a?.payOrder || !a.getOrderStatus) { out.push({ supplierOrderId: so.id, outcome: "SKIPPED", note: "supplier cannot be paid automatically" }); continue; }
    if (so.paymentStatus === "PAYMENT_UNKNOWN" || so.paymentStatus === "PAYING" || so.paymentStatus === "MANUAL") { out.push(await reconcile(db, a, so, now)); continue; }
    if (["REFUNDED", "CANCELLED"].includes(so.order.status)) {
      await db.supplierOrder.update({ where: { id: so.id }, data: { paymentStatus: "MANUAL", paymentError: `customer order is ${so.order.status}; not paying the supplier` } });
      out.push({ supplierOrderId: so.id, outcome: "MANUAL" });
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
