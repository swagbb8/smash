import type { PrismaClient } from "@prisma/client";
import type { SupplierAdapter } from "../supplier/types";
import { getAutomationSettings } from "./limits";
import { raiseAlert } from "./alerts";

/**
 * Pays supplier orders that were created unpaid (CJ payType=3) from the supplier's prepaid wallet.
 *
 * Off unless the owner switches on AutomationSettings.autoPaySupplierOrders. Each payment is:
 *   capped (per order and per day), checked with the supplier first (never pay twice), funded (wallet stays above the
 *   reserve), claimed atomically (one worker per row), then paid. A failed call is checked with the supplier again
 *   before anything is retried. Customer money is not involved: the wallet is topped up by the owner.
 */
export const MAX_PAYMENT_ATTEMPTS = 3;
const STALE_PAYING_MS = 10 * 60_000;
export const CJ_WALLET_URL = "https://www.cjdropshipping.com/my.html";

export type PaymentOutcome = { supplierOrderId: string; outcome: "PAID" | "ALREADY_PAID" | "AWAITING_FUNDS" | "MANUAL" | "SKIPPED" | "RETRY"; note?: string };

function startOfDay(now: Date) { const d = new Date(now); d.setUTCHours(0, 0, 0, 0); return d; }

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
    } catch { /* keep the last known balance */ }
    const owed = await db.supplierOrder.aggregate({ where: { supplierId: supplier.id, paymentStatus: { in: ["UNPAID", "AWAITING_FUNDS", "PAYING"] } }, _sum: { costCents: true } });
    const owedCents = owed._sum.costCents ?? 0;
    const short = walletCents !== null && walletCents - owedCents < settings.supplierReserveCents;
    if (short) {
      await raiseAlert(db, {
        kind: "supplier_wallet_low", dedupeKey: `wallet-low:${a.code}`, severity: "needs_attention",
        subject: `${a.code.toUpperCase()} wallet is low`,
        message: `Wallet $${((walletCents ?? 0) / 100).toFixed(2)}, unpaid supplier orders $${(owedCents / 100).toFixed(2)}, reserve $${(settings.supplierReserveCents / 100).toFixed(2)}. Top up: ${CJ_WALLET_URL}`,
      }, now);
    }
    out.push({ code: a.code, walletCents, owedCents, short });
  }
  return out;
}

/** True when automatic supplier payment is on and a wallet cannot cover what is owed plus the reserve. */
export async function fulfillmentFundsShort(db: PrismaClient): Promise<boolean> {
  const settings = await getAutomationSettings(db);
  if (!settings.autoPaySupplierOrders) return false;
  const wallets = await db.supplier.findMany({ where: { walletCents: { not: null }, enabled: true }, select: { id: true, walletCents: true } });
  for (const w of wallets) {
    const owed = await db.supplierOrder.aggregate({ where: { supplierId: w.id, paymentStatus: { in: ["UNPAID", "AWAITING_FUNDS", "PAYING"] } }, _sum: { costCents: true } });
    if ((w.walletCents ?? 0) - (owed._sum.costCents ?? 0) < settings.supplierReserveCents) return true;
  }
  return false;
}

export async function payDueSupplierOrders(db: PrismaClient, adapters: Map<string, SupplierAdapter>, now = new Date()): Promise<PaymentOutcome[]> {
  const settings = await getAutomationSettings(db);
  if (!settings.autoPaySupplierOrders) return [];
  const rows = await db.supplierOrder.findMany({
    where: {
      paymentRef: { not: null }, externalOrderId: { not: null },
      OR: [{ paymentStatus: { in: ["UNPAID", "AWAITING_FUNDS"] } }, { paymentStatus: "PAYING", updatedAt: { lt: new Date(now.getTime() - STALE_PAYING_MS) } }],
    },
    include: { supplier: { select: { code: true } }, order: { select: { status: true, number: true } } },
    orderBy: { createdAt: "asc" },
    take: 25,
  });
  const out: PaymentOutcome[] = [];
  for (const so of rows) {
    const a = adapters.get(so.supplier.code);
    if (!a?.payOrder || !a.getOrderStatus) { out.push({ supplierOrderId: so.id, outcome: "SKIPPED", note: "supplier cannot be paid automatically" }); continue; }
    if (["REFUNDED", "CANCELLED"].includes(so.order.status)) {
      await db.supplierOrder.update({ where: { id: so.id }, data: { paymentStatus: "MANUAL", paymentError: `customer order is ${so.order.status}; not paying the supplier` } });
      out.push({ supplierOrderId: so.id, outcome: "MANUAL" });
      continue;
    }

    // Never pay twice: ask the supplier first (this also settles a PAYING row left by an interrupted run).
    const before = await a.getOrderStatus(so.externalOrderId!).catch(() => null);
    if (before?.paid) {
      await db.supplierOrder.update({ where: { id: so.id }, data: { paymentStatus: "PAID", paidAt: so.paidAt ?? now, paymentError: null } });
      out.push({ supplierOrderId: so.id, outcome: "ALREADY_PAID" });
      continue;
    }
    if (!before) { out.push({ supplierOrderId: so.id, outcome: "RETRY", note: "could not read the supplier's order status" }); continue; }

    // Limits.
    if (so.costCents > settings.maxSpendPerOrderCents) {
      await db.supplierOrder.update({ where: { id: so.id }, data: { paymentStatus: "MANUAL", paymentError: `cost $${(so.costCents / 100).toFixed(2)} is over the per-order limit` } });
      await raiseAlert(db, { kind: "supplier_payment_manual", dedupeKey: `pay-manual:${so.id}`, severity: "needs_attention", subject: `Order ${so.order.number}: pay the supplier yourself`, message: `Supplier cost is over your per-order auto-pay limit. Pay it in the supplier's site or raise the limit.` }, now);
      out.push({ supplierOrderId: so.id, outcome: "MANUAL", note: "over per-order limit" });
      continue;
    }
    const paidToday = await db.supplierOrder.aggregate({ where: { paymentStatus: "PAID", paidAt: { gte: startOfDay(now) } }, _sum: { costCents: true } });
    if ((paidToday._sum.costCents ?? 0) + so.costCents > settings.maxSupplierSpendPerDayCents) {
      out.push({ supplierOrderId: so.id, outcome: "SKIPPED", note: "daily supplier spend limit reached" });
      continue;
    }

    // Funds: the wallet must cover this order and still keep the reserve.
    let wallet: number;
    try { wallet = (await a.getBalance!()).availableCents; } catch { out.push({ supplierOrderId: so.id, outcome: "RETRY", note: "could not read the wallet" }); continue; }
    await db.supplier.update({ where: { id: so.supplierId }, data: { walletCents: wallet, walletCheckedAt: now } });
    if (wallet - so.costCents < settings.supplierReserveCents) {
      await db.supplierOrder.update({ where: { id: so.id }, data: { paymentStatus: "AWAITING_FUNDS", paymentError: null } });
      await raiseAlert(db, { kind: "supplier_wallet_low", dedupeKey: `wallet-low:${so.supplier.code}`, severity: "needs_attention", subject: `${so.supplier.code.toUpperCase()} wallet is too low to pay orders`, message: `Wallet $${(wallet / 100).toFixed(2)}; order ${so.order.number} needs $${(so.costCents / 100).toFixed(2)} and the reserve is $${(settings.supplierReserveCents / 100).toFixed(2)}. Top up: ${CJ_WALLET_URL}` }, now);
      out.push({ supplierOrderId: so.id, outcome: "AWAITING_FUNDS" });
      continue;
    }

    // Claim the row so only one worker pays it.
    const claimed = await db.supplierOrder.updateMany({ where: { id: so.id, paymentStatus: so.paymentStatus!, updatedAt: so.updatedAt }, data: { paymentStatus: "PAYING" } });
    if (claimed.count !== 1) { out.push({ supplierOrderId: so.id, outcome: "SKIPPED", note: "another worker has it" }); continue; }
    try {
      await a.payOrder(so.paymentRef!);
      await db.supplierOrder.update({ where: { id: so.id }, data: { paymentStatus: "PAID", paidAt: now, paymentError: null } });
      await db.orderEvent.create({ data: { orderId: so.orderId, type: "SUPPLIER_PAID", message: `${so.supplier.code} paid $${(so.costCents / 100).toFixed(2)} from the wallet` } });
      out.push({ supplierOrderId: so.id, outcome: "PAID" });
    } catch (e) {
      const msg = (e as Error).message.slice(0, 300);
      // The call may have gone through even though we saw an error: check before deciding.
      const after = await a.getOrderStatus(so.externalOrderId!).catch(() => null);
      if (after?.paid) {
        await db.supplierOrder.update({ where: { id: so.id }, data: { paymentStatus: "PAID", paidAt: now, paymentError: null } });
        out.push({ supplierOrderId: so.id, outcome: "PAID", note: "confirmed after an error" });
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
