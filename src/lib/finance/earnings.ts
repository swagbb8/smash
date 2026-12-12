import type { LedgerMode, PayoutSettings, PrismaClient } from "@prisma/client";
import { balances, reconciledProfit } from "./ledger";
import { getAutomationSettings } from "../automation/limits";
import { OWED_STATUSES } from "../automation/supplier-payments";

/**
 * Conservative owner earnings. Starts from Stripe's verified available balance and holds back, once each:
 *   supplier wallet top-ups needed (owed + unknown + active checkout reservations + reserve - wallet; supplier bills are
 *   paid from the wallet, so they are counted here and not again), sales tax owed, the refund allowance, open disputes,
 *   the next month of known running costs, and the retained operating capital. Payouts already created have left
 *   Stripe's available balance, so they are not subtracted again. Anything that cannot be verified makes the result
 *   "unverified" and the eligible amount 0.
 */
export type StripeFigures = { availableCents: number; pendingCents: number; openDisputesCents: number } | null;
export type Hold = { label: string; cents: number };
export type Earnings = {
  mode: LedgerMode;
  verified: boolean;
  reasons: string[];
  revenue30dCents: number;
  estimatedProfit30dCents: number;
  reconciledProfitCents: number;
  stripeAvailableCents: number | null;
  stripePendingCents: number | null;
  wallets: { code: string; walletCents: number | null }[];
  requiredCapitalCents: number;
  liabilitiesCents: number;
  holds: Hold[];
  eligibleBeforeSplitCents: number;
  eligibleCents: number;
  distributedCents: number;
};

export async function ownerEarnings(db: PrismaClient, mode: LedgerMode, stripe: StripeFigures, payout: PayoutSettings, now = new Date()): Promise<Earnings> {
  const reasons: string[] = [];
  const auto = await getAutomationSettings(db);
  const since30 = new Date(now.getTime() - 30 * 86_400_000);
  const [b, b30, est, refundHold, prepaid] = await Promise.all([
    balances(db, mode),
    balances(db, mode, { since: since30 }),
    db.orderProfit.aggregate({ where: { estimatedAt: { gte: since30 } }, _sum: { estProfitCents: true } }),
    db.orderProfit.aggregate({ where: { estimatedAt: { gte: new Date(now.getTime() - 45 * 86_400_000) } }, _sum: { estRefundAllowanceCents: true } }),
    db.supplier.findMany({ where: { enabled: true, fundingType: { in: ["PREPAID_MANUAL_TOPUP", "PREPAID_AUTOMATIC_TOPUP"] } }, select: { id: true, code: true, walletCents: true } }),
  ]);

  let topUpCents = 0;
  let supplierOwed = 0;
  for (const w of prepaid) {
    const owed = (await db.supplierOrder.aggregate({ where: { supplierId: w.id, paymentStatus: { in: OWED_STATUSES } }, _sum: { costCents: true } }))._sum.costCents ?? 0;
    const held = await db.checkoutReservation.aggregate({ where: { supplierId: w.id, status: "ACTIVE" }, _sum: { supplierCostCents: true, shippingCents: true } });
    const committed = owed + (held._sum.supplierCostCents ?? 0) + (held._sum.shippingCents ?? 0);
    supplierOwed += owed;
    if (w.walletCents === null) { reasons.push(`${w.code.toUpperCase()} wallet balance unknown`); continue; }
    topUpCents += Math.max(0, committed + auto.supplierReserveCents - w.walletCents);
  }
  if (!stripe) reasons.push("Stripe balance not available");

  const holds: Hold[] = [
    { label: "Supplier wallet top-ups needed", cents: topUpCents },
    { label: "Sales tax owed", cents: Math.max(0, b.sales_tax_payable) },
    { label: "Refund allowance (45 days)", cents: refundHold._sum.estRefundAllowanceCents ?? 0 },
    { label: "Open disputes", cents: stripe?.openDisputesCents ?? 0 },
    { label: "Next month's running costs", cents: payout.monthlyOperatingCents },
    { label: "Operating capital kept", cents: payout.minRetainedCents },
  ];
  const held = holds.reduce((n, h) => n + h.cents, 0);
  const verified = reasons.length === 0;
  const eligibleBeforeSplit = verified ? Math.max(0, stripe!.availableCents - held) : 0;
  let eligible = Math.floor((eligibleBeforeSplit * Math.min(Math.max(payout.distributePct, 0), 100)) / 100);
  eligible = Math.min(eligible, payout.maxPayoutCents);
  if (eligible < payout.minPayoutCents) eligible = 0;

  return {
    mode, verified, reasons,
    revenue30dCents: b30.sales_revenue,
    estimatedProfit30dCents: est._sum.estProfitCents ?? 0,
    reconciledProfitCents: reconciledProfit(b),
    stripeAvailableCents: stripe?.availableCents ?? null,
    stripePendingCents: stripe?.pendingCents ?? null,
    wallets: prepaid.map((w) => ({ code: w.code, walletCents: w.walletCents })),
    requiredCapitalCents: payout.minRetainedCents + payout.monthlyOperatingCents + auto.supplierReserveCents,
    liabilitiesCents: supplierOwed + Math.max(0, b.sales_tax_payable) + Math.max(0, b.refund_liabilities) + (stripe?.openDisputesCents ?? 0),
    holds,
    eligibleBeforeSplitCents: eligibleBeforeSplit,
    eligibleCents: eligible,
    distributedCents: b.owner_distributions,
  };
}
