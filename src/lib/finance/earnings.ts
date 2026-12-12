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
 *
 * Verified means the books themselves check out (verifyBooks), not just that Stripe answered: a recent complete
 * sync, a recent reconciliation with no difference, an empty review queue, no paid order missing from the books, no
 * unmatched money, no supplier payment with an unknown outcome, no refund still unconfirmed, and fresh wallet balances.
 */
const MAX_BOOKS_AGE_MS = 2 * 3600_000;
const ago = (d: Date, now: Date) => `${Math.round((now.getTime() - d.getTime()) / 60_000)} min ago`;

export async function verifyBooks(db: PrismaClient, mode: LedgerMode, now = new Date()): Promise<string[]> {
  const r: string[] = [];
  const st = await db.ledgerSyncState.findUnique({ where: { key: `stripe:${mode}` } });
  if (!st?.syncedAt) r.push("Books have not synced with Stripe yet");
  else {
    if (st.resumeAfter) r.push("Stripe sync is not finished");
    if (now.getTime() - st.syncedAt.getTime() > MAX_BOOKS_AGE_MS) r.push(`Books last synced ${ago(st.syncedAt, now)}`);
    if (!st.reconciledAt || now.getTime() - st.reconciledAt.getTime() > MAX_BOOKS_AGE_MS) r.push("Stripe balance not reconciled in the last 2 hours");
    else if ((st.diffPendingCents ?? 0) !== 0 || (st.diffAvailableCents ?? 0) !== 0) r.push(`Books differ from Stripe ($${((st.diffAvailableCents ?? 0) / 100).toFixed(2)} settled, $${((st.diffPendingCents ?? 0) / 100).toFixed(2)} settling)`);
    if (st.missingOrders > 0) r.push(`${st.missingOrders} paid order${st.missingOrders === 1 ? " is" : "s are"} missing from the books`);
  }
  const [openReview, unknown, refunds, b] = await Promise.all([
    db.ledgerReviewItem.count({ where: { mode, resolvedAt: null } }),
    db.supplierOrder.count({ where: { paymentStatus: "PAYMENT_UNKNOWN" } }),
    db.refund.count({ where: { OR: [{ status: "FAILED" }, { status: "PENDING", createdAt: { lt: new Date(now.getTime() - 3600_000) } }] } }),
    balances(db, mode),
  ]);
  if (openReview) r.push(`${openReview} transaction${openReview === 1 ? " needs" : "s need"} review`);
  if (unknown) r.push(`${unknown} supplier payment${unknown === 1 ? " has" : "s have"} an unknown outcome`);
  if (refunds) r.push(`${refunds} refund${refunds === 1 ? " is" : "s are"} not confirmed`);
  if (b.unmatched_receipts !== 0) r.push("Customer payments not yet matched to orders");
  if (b.suspense !== 0) r.push("Money in the books still needs classifying");
  if (b.sales_tax_payable < 0) r.push("Sales tax in the books is negative");
  return r;
}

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
  books: { salesCents: number; taxOwedCents: number; supplierCostsCents: number; shippingCents: number; feesCents: number; refundsCents: number; disputesCents: number };
};

export async function ownerEarnings(db: PrismaClient, mode: LedgerMode, stripe: StripeFigures, payout: PayoutSettings, now = new Date(), opts: { refreshWallets?: () => Promise<unknown> } = {}): Promise<Earnings> {
  const auto = await getAutomationSettings(db);
  const staleBefore = new Date(now.getTime() - auto.walletMaxAgeMinutes * 60_000);
  // A stale wallet balance is refreshed before anything is worked out from it.
  if (opts.refreshWallets && (await db.supplier.count({ where: { enabled: true, fundingType: { in: ["PREPAID_MANUAL_TOPUP", "PREPAID_AUTOMATIC_TOPUP"] }, OR: [{ walletCheckedAt: null }, { walletCheckedAt: { lt: staleBefore } }] } }))) {
    await opts.refreshWallets().catch(() => {});
  }
  const reasons: string[] = await verifyBooks(db, mode, now);
  const since30 = new Date(now.getTime() - 30 * 86_400_000);
  const [b, b30, est, refundHold, prepaid] = await Promise.all([
    balances(db, mode),
    balances(db, mode, { since: since30 }),
    db.orderProfit.aggregate({ where: { estimatedAt: { gte: since30 } }, _sum: { estProfitCents: true } }),
    db.orderProfit.aggregate({ where: { estimatedAt: { gte: new Date(now.getTime() - 45 * 86_400_000) } }, _sum: { estRefundAllowanceCents: true } }),
    db.supplier.findMany({ where: { enabled: true, fundingType: { in: ["PREPAID_MANUAL_TOPUP", "PREPAID_AUTOMATIC_TOPUP"] } }, select: { id: true, code: true, walletCents: true, walletCheckedAt: true } }),
  ]);
  const pendingRefunds = (await db.refund.aggregate({ where: { status: "PENDING" }, _sum: { amountCents: true } }))._sum.amountCents ?? 0;

  let topUpCents = 0;
  let supplierOwed = 0;
  for (const w of prepaid) {
    const owed = (await db.supplierOrder.aggregate({ where: { supplierId: w.id, paymentStatus: { in: OWED_STATUSES } }, _sum: { costCents: true } }))._sum.costCents ?? 0;
    const held = await db.checkoutReservation.aggregate({ where: { supplierId: w.id, status: "ACTIVE" }, _sum: { supplierCostCents: true, shippingCents: true } });
    const committed = owed + (held._sum.supplierCostCents ?? 0) + (held._sum.shippingCents ?? 0);
    supplierOwed += owed;
    if (w.walletCents === null) { reasons.push(`${w.code.toUpperCase()} wallet balance unknown`); continue; }
    if (!w.walletCheckedAt || w.walletCheckedAt < staleBefore) reasons.push(`${w.code.toUpperCase()} wallet balance is out of date`);
    topUpCents += Math.max(0, committed + auto.supplierReserveCents - w.walletCents);
  }
  if (!stripe) reasons.push("Stripe balance not available");

  const holds: Hold[] = [
    { label: "Supplier wallet top-ups needed", cents: topUpCents },
    { label: "Sales tax owed", cents: Math.max(0, b.sales_tax_payable) },
    { label: "Refund allowance (45 days)", cents: refundHold._sum.estRefundAllowanceCents ?? 0 },
    { label: "Refunds in progress", cents: pendingRefunds },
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
    distributedCents: b.owner_distributions + b.owner_withdrawals,
    books: { salesCents: b.sales_revenue, taxOwedCents: b.sales_tax_payable, supplierCostsCents: b.cogs, shippingCents: b.shipping_expense, feesCents: b.processing_fees, refundsCents: b.refunds, disputesCents: b.disputes },
  };
}
