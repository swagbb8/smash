import type { PrismaClient } from "@prisma/client";
import { getPricingPolicy } from "../commerce/policy";
import { ACCOUNTED_ORDER_STATUSES, actualOrderProfit, paymentFeeEstimateCents } from "./profit";

// Months are UTC calendar months. Every timestamp and expense date is stored in UTC.

export function monthKey(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function nextMonth(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

export interface PnlOrder {
  createdAt: Date;
  booked: boolean;            // true once a live supplier order carries a real cost
  revenueCents: number;
  productCostCents: number;
  shippingCents: number;
  paymentFeeCents: number;
  paymentFeeEstimated: boolean;
}

export interface PnlRefund {
  createdAt: Date;
  amountCents: number;
}

export interface PnlExpense {
  date: Date;
  amountCents: number;
  recurring: boolean;
}

export interface PnlMonth {
  month: string;
  bookedOrders: number;
  revenueCents: number;
  refundsCents: number;
  productCostCents: number;
  shippingPaidCents: number;
  paymentFeesCents: number;
  paymentFeesEstimatedCents: number;
  grossMarginCents: number;   // revenue - product cost - shipping - payment fees (booked orders only)
  expensesCents: number;
  netProfitCents: number;     // gross margin - refunds - expenses
  awaitingSupplierCostOrders: number;       // paid orders with no supplier cost booked yet, excluded above
  awaitingSupplierCostRevenueCents: number; // their revenue, shown as a memo only
}

/** Expenses that count in a month: one-off expenses dated in it, and recurring ones that started on or before it. */
export function expensesCountedIn(expenses: PnlExpense[], month: string): PnlExpense[] {
  return expenses.filter((e) => {
    const key = monthKey(e.date);
    return key === month || (e.recurring && key < month);
  });
}

export function expensesForMonth(expenses: PnlExpense[], month: string): number {
  return expensesCountedIn(expenses, month).reduce((s, e) => s + e.amountCents, 0);
}

export function buildMonthlyPnl(input: {
  orders: PnlOrder[];
  refunds: PnlRefund[];
  expenses: PnlExpense[];
  through?: string; // YYYY-MM; the table runs at least this far even with no activity
}): PnlMonth[] {
  const keys = [
    ...input.orders.map((o) => monthKey(o.createdAt)),
    ...input.refunds.map((r) => monthKey(r.createdAt)),
    ...input.expenses.map((e) => monthKey(e.date)),
  ].sort();
  if (keys.length === 0 && !input.through) return [];
  const start = keys[0] ?? input.through!;
  const last = [keys[keys.length - 1] ?? start, input.through ?? start].sort().pop()!;

  const rows: PnlMonth[] = [];
  for (let month = start; month <= last; month = nextMonth(month)) {
    const orders = input.orders.filter((o) => monthKey(o.createdAt) === month);
    const booked = orders.filter((o) => o.booked);
    const awaiting = orders.filter((o) => !o.booked);
    const revenueCents = booked.reduce((s, o) => s + o.revenueCents, 0);
    const productCostCents = booked.reduce((s, o) => s + o.productCostCents, 0);
    const shippingPaidCents = booked.reduce((s, o) => s + o.shippingCents, 0);
    const paymentFeesCents = booked.reduce((s, o) => s + o.paymentFeeCents, 0);
    const refundsCents = input.refunds.filter((r) => monthKey(r.createdAt) === month).reduce((s, r) => s + r.amountCents, 0);
    const expensesCents = expensesForMonth(input.expenses, month);
    const grossMarginCents = revenueCents - productCostCents - shippingPaidCents - paymentFeesCents;
    rows.push({
      month,
      bookedOrders: booked.length,
      revenueCents,
      refundsCents,
      productCostCents,
      shippingPaidCents,
      paymentFeesCents,
      paymentFeesEstimatedCents: booked.filter((o) => o.paymentFeeEstimated).reduce((s, o) => s + o.paymentFeeCents, 0),
      grossMarginCents,
      expensesCents,
      netProfitCents: grossMarginCents - refundsCents - expensesCents,
      awaitingSupplierCostOrders: awaiting.length,
      awaitingSupplierCostRevenueCents: awaiting.reduce((s, o) => s + o.revenueCents, 0),
    });
  }
  return rows;
}

/** Loads the monthly P&L from the database. Fees use Stripe's figure where supplied, otherwise the policy estimate. */
export async function loadMonthlyPnl(db: PrismaClient, through: Date = new Date()): Promise<PnlMonth[]> {
  const [orders, refunds, expenses, policy] = await Promise.all([
    db.order.findMany({ where: { status: { in: ACCOUNTED_ORDER_STATUSES } }, include: { supplierOrders: true, profit: true } }),
    db.refund.findMany({ select: { createdAt: true, amountCents: true } }),
    db.expense.findMany({ select: { date: true, amountCents: true, recurring: true } }),
    getPricingPolicy(db),
  ]);
  const pnlOrders: PnlOrder[] = orders.map((o) => {
    const a = actualOrderProfit({
      revenueCents: o.totalCents - o.taxCents, // tax collected is not revenue
      refundedCents: o.refundedCents,
      supplierOrders: o.supplierOrders,
      stripeFeeCents: o.profit?.stripeFeeCents ?? null,
      estimatedFeeCents: o.profit?.estPaymentFeeCents ?? paymentFeeEstimateCents(o.totalCents, policy),
    });
    return {
      createdAt: o.createdAt,
      booked: a.booked,
      revenueCents: a.revenueCents,
      productCostCents: a.productCostCents,
      shippingCents: a.shippingPaidCents,
      paymentFeeCents: a.paymentFeeCents,
      paymentFeeEstimated: a.paymentFeeSource === "ESTIMATED",
    };
  });
  return buildMonthlyPnl({ orders: pnlOrders, refunds, expenses, through: monthKey(through) });
}
