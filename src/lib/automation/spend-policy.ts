import type { Prisma, PrismaClient } from "@prisma/client";

/**
 * One daily supplier-spending limit for every supplier, whatever way it is paid. Money counts once, when it is
 * actually committed:
 *  - prepaid wallets (CJ): when a payment is made or in flight (PAID today, PAYING, PAYMENT_UNKNOWN). Creating the
 *    unpaid order commits nothing.
 *  - suppliers that bill a card or invoice when an order is submitted (Printful, Printify, Prodigi, ...): when the
 *    supplier order is created (PENDING onward).
 * Both the order-submission gate and the wallet-payment worker take the same lock and use this same count, so
 * switching suppliers or payment methods cannot get past the limit.
 */
export const SPEND_LOCK_KEY = 73_422_102;
export const PREPAID_FUNDING = ["PREPAID_MANUAL_TOPUP", "PREPAID_AUTOMATIC_TOPUP"] as const;
type Tx = Pick<PrismaClient, "supplierOrder" | "$executeRaw">;

export function startOfSpendDay(now: Date) { const d = new Date(now); d.setUTCHours(0, 0, 0, 0); return d; }

export async function lockSpend(tx: Pick<PrismaClient, "$executeRaw">) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SPEND_LOCK_KEY})`;
}

/** Supplier money committed today across all suppliers (see above). excludeId leaves one order out (the one being decided). */
export async function supplierSpendToday(tx: Tx, now: Date, excludeId?: string): Promise<number> {
  const day = startOfSpendDay(now);
  const not = excludeId ? { id: { not: excludeId } } : {};
  const where: Prisma.SupplierOrderWhereInput = {
    ...not,
    OR: [
      { supplier: { fundingType: { in: [...PREPAID_FUNDING] } }, OR: [{ paymentStatus: "PAID", paidAt: { gte: day } }, { paymentStatus: { in: ["PAYING", "PAYMENT_UNKNOWN", "SUPPLIER_AUTOPAY"] } }] },
      { supplier: { fundingType: { notIn: [...PREPAID_FUNDING] } }, createdAt: { gte: day }, status: { in: ["PENDING", "SUBMITTED", "CONFIRMED", "SHIPPED"] } },
    ],
  };
  return (await tx.supplierOrder.aggregate({ where, _sum: { costCents: true } }))._sum.costCents ?? 0;
}

/** The stricter of the two daily limits the owner has set (Settings and automation limits). 0 or less blocks. */
export function effectiveDailyCap(controlsCapCents: number | null | undefined, automationCapCents: number | null | undefined) {
  const caps = [controlsCapCents, automationCapCents].filter((c): c is number => typeof c === "number");
  return caps.length ? Math.min(...caps) : 0;
}
