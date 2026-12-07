import type { OrderStatus, PrismaClient } from "@prisma/client";
import { getPricingPolicy, type PricingPolicy } from "../commerce/policy";
import { routeVariant } from "../automation/fulfillment";

/** Order statuses that represent money taken from a customer. Cancelled, failed and unpaid orders are excluded. */
export const ACCOUNTED_ORDER_STATUSES: OrderStatus[] = [
  "PAID", "SUBMITTED_TO_SUPPLIER", "PARTIALLY_SHIPPED", "SHIPPED", "DELIVERED", "ON_HOLD", "AWAITING_APPROVAL", "REFUNDED",
];

export function paymentFeeEstimateCents(amountCents: number, p: Pick<PricingPolicy, "paymentFeeRate" | "paymentFeeFixedCents">): number {
  return Math.round(amountCents * p.paymentFeeRate) + p.paymentFeeFixedCents;
}

// ---------- Estimate: fixed at the time of sale ----------

export interface EstimateInput {
  revenueCents: number;
  productCostCents: number;  // cheapest in-stock supplier product cost at the time of sale
  shippingCents: number;     // cheapest in-stock supplier freight at the time of sale
  routed: boolean;           // false when some line had no in-stock supplier at the time of sale
  policy: PricingPolicy;
}

export interface OrderEstimate {
  revenueCents: number;
  productCostCents: number;
  shippingCents: number;
  paymentFeeCents: number;
  refundAllowanceCents: number;
  profitCents: number | null; // null when the order could not be routed at the time of sale
}

export function estimateOrderProfit(i: EstimateInput): OrderEstimate {
  const paymentFeeCents = paymentFeeEstimateCents(i.revenueCents, i.policy);
  const refundAllowanceCents = Math.round(i.revenueCents * i.policy.refundAllowanceRate);
  const profitCents = i.routed
    ? i.revenueCents - i.productCostCents - i.shippingCents - paymentFeeCents - refundAllowanceCents
    : null;
  return { revenueCents: i.revenueCents, productCostCents: i.productCostCents, shippingCents: i.shippingCents, paymentFeeCents, refundAllowanceCents, profitCents };
}

// ---------- Actual: from booked supplier cost, refunds and fees ----------

export interface BookedSupplierOrder {
  status: string;
  costCents: number;     // total charged by the supplier, freight included
  shippingCents: number; // freight portion of costCents
}

export interface ActualInput {
  revenueCents: number;
  refundedCents: number;
  supplierOrders: BookedSupplierOrder[];
  stripeFeeCents: number | null;   // set only from a Stripe balance transaction
  estimatedFeeCents: number;       // used when Stripe has not supplied the fee
  recoveredCents?: number;         // supplier claim money recovered for this order; reduces its cost
}

export interface OrderActual {
  booked: boolean;                  // true once a live supplier order carries a real cost
  revenueCents: number;
  refundedCents: number;
  supplierCostCents: number;
  shippingPaidCents: number;
  productCostCents: number;
  paymentFeeCents: number;
  paymentFeeSource: "STRIPE" | "ESTIMATED";
  recoveredCents: number;           // supplier claim recoveries credited to this order
  profitCents: number | null;       // null until the supplier cost is booked
}

export function actualOrderProfit(i: ActualInput): OrderActual {
  const live = i.supplierOrders.filter((s) => s.status !== "FAILED" && s.status !== "CANCELLED");
  const booked = live.length > 0;
  const supplierCostCents = live.reduce((s, x) => s + x.costCents, 0);
  const shippingPaidCents = Math.min(live.reduce((s, x) => s + x.shippingCents, 0), supplierCostCents);
  const productCostCents = supplierCostCents - shippingPaidCents;
  const fromStripe = i.stripeFeeCents !== null;
  const paymentFeeCents = fromStripe ? i.stripeFeeCents! : i.estimatedFeeCents;
  const recoveredCents = i.recoveredCents ?? 0;
  const profitCents = booked ? i.revenueCents - i.refundedCents - supplierCostCents + recoveredCents - paymentFeeCents : null;
  return {
    booked,
    revenueCents: i.revenueCents,
    refundedCents: i.refundedCents,
    supplierCostCents,
    shippingPaidCents,
    productCostCents,
    paymentFeeCents,
    paymentFeeSource: fromStripe ? "STRIPE" : "ESTIMATED",
    recoveredCents,
    profitCents,
  };
}

// ---------- Database: writing the estimate and the Stripe fee ----------

/**
 * Stores the estimated profit for an order at the time of sale. Idempotent: an order that already
 * has an estimate keeps it, so later cost changes never rewrite what was estimated.
 */
export async function recordEstimatedProfit(db: PrismaClient, orderId: string, policy?: PricingPolicy) {
  const existing = await db.orderProfit.findUnique({ where: { orderId } });
  if (existing) return existing;
  const order = await db.order.findUniqueOrThrow({ where: { id: orderId }, include: { items: true } });
  const p = policy ?? (await getPricingPolicy(db));
  let productCostCents = 0;
  let shippingCents = 0;
  let routed = true;
  for (const item of order.items) {
    const route = await routeVariant(db, item.variantId, item.quantity);
    if (!route) {
      routed = false;
      continue;
    }
    productCostCents += route.costCents * item.quantity;
    shippingCents += route.shippingCents * item.quantity;
  }
  const e = estimateOrderProfit({ revenueCents: order.totalCents - order.taxCents, productCostCents, shippingCents, routed, policy: p });
  return db.orderProfit.upsert({
    where: { orderId },
    update: {},
    create: {
      orderId,
      estRevenueCents: e.revenueCents,
      estProductCostCents: e.productCostCents,
      estShippingCents: e.shippingCents,
      estPaymentFeeCents: e.paymentFeeCents,
      estRefundAllowanceCents: e.refundAllowanceCents,
      estProfitCents: e.profitCents,
      estNote: routed ? null : "no in-stock supplier route at the time of sale",
    },
  });
}

/**
 * Records the real Stripe fee when the webhook supplies an expanded balance transaction with a
 * fee. A bare balance transaction ID carries no fee, so nothing is recorded and the estimate stays.
 */
export async function recordStripeFee(
  db: PrismaClient,
  paymentIntentId: string,
  balanceTransaction: unknown,
): Promise<"RECORDED" | "NOT_SUPPLIED" | "NO_ORDER"> {
  if (!balanceTransaction || typeof balanceTransaction !== "object") return "NOT_SUPPLIED";
  const bt = balanceTransaction as { id?: unknown; fee?: unknown };
  if (typeof bt.id !== "string" || typeof bt.fee !== "number" || !Number.isInteger(bt.fee) || bt.fee < 0) return "NOT_SUPPLIED";
  const order = await db.order.findUnique({ where: { stripePaymentIntent: paymentIntentId }, select: { id: true } });
  if (!order) return "NO_ORDER";
  await recordEstimatedProfit(db, order.id);
  await db.orderProfit.update({
    where: { orderId: order.id },
    data: { stripeFeeCents: bt.fee, stripeBalanceTxnId: bt.id, stripeFeeRecordedAt: new Date() },
  });
  return "RECORDED";
}

// ---------- Reporting: both numbers, kept apart ----------

export interface OrderEconomicsRow {
  orderId: string;
  number: string;
  createdAt: Date;
  status: string;
  actual: OrderActual;
  estimate: OrderEstimate | null; // the stored estimate, or null when none was recorded
}

export async function loadOrderEconomics(db: PrismaClient, since?: Date): Promise<OrderEconomicsRow[]> {
  const [orders, policy] = await Promise.all([
    db.order.findMany({
      where: { status: { in: ACCOUNTED_ORDER_STATUSES }, createdAt: since ? { gte: since } : undefined },
      include: { supplierOrders: true, profit: true },
      orderBy: { createdAt: "desc" },
    }),
    getPricingPolicy(db),
  ]);
  return orders.map((o) => {
    const profit = o.profit;
    const actual = actualOrderProfit({
      revenueCents: o.totalCents - o.taxCents, // tax collected is not revenue
      refundedCents: o.refundedCents,
      supplierOrders: o.supplierOrders,
      recoveredCents: profit?.recoveredCents ?? 0,
      stripeFeeCents: profit?.stripeFeeCents ?? null,
      estimatedFeeCents: profit?.estPaymentFeeCents ?? paymentFeeEstimateCents(o.totalCents, policy),
    });
    const estimate: OrderEstimate | null = profit
      ? {
          revenueCents: profit.estRevenueCents,
          productCostCents: profit.estProductCostCents,
          shippingCents: profit.estShippingCents,
          paymentFeeCents: profit.estPaymentFeeCents,
          refundAllowanceCents: profit.estRefundAllowanceCents,
          profitCents: profit.estProfitCents,
        }
      : null;
    return { orderId: o.id, number: o.number, createdAt: o.createdAt, status: o.status, actual, estimate };
  });
}

export interface EconomicsSummary {
  actual: { orders: number; revenueCents: number; refundedCents: number; productCostCents: number; shippingPaidCents: number; paymentFeeCents: number; paymentFeeEstimatedCents: number; recoveredCents: number; profitCents: number; lossOrders: number };
  awaitingSupplierCost: { orders: number; revenueCents: number };
  estimated: { orders: number; revenueCents: number; productCostCents: number; shippingCents: number; paymentFeeCents: number; refundAllowanceCents: number; profitCents: number };
  missingEstimate: number;
  sameOrderDifferenceCents: number; // actual minus estimate, over orders that have both; shown on its own line, never added to either total
}

/** Totals for actual and estimated profit, computed separately. Only booked orders enter the actual total. */
export function summarizeEconomics(rows: OrderEconomicsRow[]): EconomicsSummary {
  const s: EconomicsSummary = {
    actual: { orders: 0, revenueCents: 0, refundedCents: 0, productCostCents: 0, shippingPaidCents: 0, paymentFeeCents: 0, paymentFeeEstimatedCents: 0, recoveredCents: 0, profitCents: 0, lossOrders: 0 },
    awaitingSupplierCost: { orders: 0, revenueCents: 0 },
    estimated: { orders: 0, revenueCents: 0, productCostCents: 0, shippingCents: 0, paymentFeeCents: 0, refundAllowanceCents: 0, profitCents: 0 },
    missingEstimate: 0,
    sameOrderDifferenceCents: 0,
  };
  for (const r of rows) {
    const a = r.actual;
    if (a.booked && a.profitCents !== null) {
      s.actual.orders++;
      s.actual.revenueCents += a.revenueCents;
      s.actual.refundedCents += a.refundedCents;
      s.actual.productCostCents += a.productCostCents;
      s.actual.shippingPaidCents += a.shippingPaidCents;
      s.actual.paymentFeeCents += a.paymentFeeCents;
      if (a.paymentFeeSource === "ESTIMATED") s.actual.paymentFeeEstimatedCents += a.paymentFeeCents;
      s.actual.recoveredCents += a.recoveredCents;
      s.actual.profitCents += a.profitCents;
      if (a.profitCents < 0) s.actual.lossOrders++;
    } else {
      s.awaitingSupplierCost.orders++;
      s.awaitingSupplierCost.revenueCents += r.actual.revenueCents;
    }
    const e = r.estimate;
    if (e && e.profitCents !== null) {
      s.estimated.orders++;
      s.estimated.revenueCents += e.revenueCents;
      s.estimated.productCostCents += e.productCostCents;
      s.estimated.shippingCents += e.shippingCents;
      s.estimated.paymentFeeCents += e.paymentFeeCents;
      s.estimated.refundAllowanceCents += e.refundAllowanceCents;
      s.estimated.profitCents += e.profitCents;
    }
    if (!r.estimate) s.missingEstimate++;
    if (r.actual.booked && r.actual.profitCents !== null && r.estimate?.profitCents != null) {
      s.sameOrderDifferenceCents += r.actual.profitCents - r.estimate.profitCents;
    }
  }
  return s;
}
