import type { PrismaClient } from "@prisma/client";

const REVENUE_STATUSES = ["PAID", "SUBMITTED_TO_SUPPLIER", "PARTIALLY_SHIPPED", "SHIPPED", "DELIVERED", "ON_HOLD", "AWAITING_APPROVAL", "PARTIALLY_REFUNDED"] as const;

export interface FinanceSummary {
  grossRevenueCents: number;
  refundsCents: number;
  netRevenueCents: number;
  supplierCostCents: number;
  paymentFeesCents: number;
  netOperatingProfitCents: number;
  outstandingOrders: number;
  orderCount: number;
  unprofitableOrderIds: string[];
}

/** Stripe's standard card fee estimate used for dashboard figures until real balance transactions are synced. */
export function estimatePaymentFeeCents(amountCents: number, rate = 0.029, fixed = 30) {
  return Math.round(amountCents * rate) + fixed;
}

export async function financeSummary(db: PrismaClient, since?: Date): Promise<FinanceSummary> {
  const orders = await db.order.findMany({
    where: { status: { in: [...REVENUE_STATUSES, "REFUNDED", "CANCELLED"] }, createdAt: since ? { gte: since } : undefined },
    include: { supplierOrders: true },
  });
  let gross = 0, refunds = 0, supplier = 0, fees = 0, outstanding = 0;
  const unprofitable: string[] = [];
  for (const o of orders) {
    if (o.status === "CANCELLED") continue;
    gross += o.totalCents - o.taxCents; // tax collected is not revenue
    refunds += o.refundedCents;
    const sCost = o.supplierOrders.filter((s) => s.status !== "FAILED" && s.status !== "CANCELLED").reduce((s, x) => s + x.costCents, 0);
    const fee = estimatePaymentFeeCents(o.totalCents);
    supplier += sCost;
    fees += fee;
    const profit = o.totalCents - o.taxCents - o.refundedCents - sCost - fee;
    if (o.status !== "REFUNDED" && profit < 0) unprofitable.push(o.id);
    if (["PAID", "SUBMITTED_TO_SUPPLIER", "PARTIALLY_SHIPPED", "ON_HOLD"].includes(o.status)) outstanding++;
  }
  const net = gross - refunds;
  return {
    grossRevenueCents: gross,
    refundsCents: refunds,
    netRevenueCents: net,
    supplierCostCents: supplier,
    paymentFeesCents: fees,
    netOperatingProfitCents: net - supplier - fees,
    outstandingOrders: outstanding,
    orderCount: orders.filter((o) => o.status !== "CANCELLED").length,
    unprofitableOrderIds: unprofitable,
  };
}

export async function bestSellers(db: PrismaClient, limit = 10) {
  const rows = await db.orderItem.groupBy({
    by: ["productId"],
    _sum: { quantity: true },
    orderBy: { _sum: { quantity: "desc" } },
    take: limit,
  });
  const products = await db.product.findMany({ where: { id: { in: rows.map((r) => r.productId) } }, select: { id: true, title: true } });
  return rows.map((r) => ({ productId: r.productId, title: products.find((p) => p.id === r.productId)?.title ?? "", units: r._sum.quantity ?? 0 }));
}

export async function supplierReliability(db: PrismaClient) {
  return db.supplier.findMany({
    include: { reliability: true, _count: { select: { orders: true } } },
    orderBy: { code: "asc" },
  });
}
