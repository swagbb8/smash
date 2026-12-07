import type { PrismaClient } from "@prisma/client";
import { raiseAlert } from "./alerts";

export interface StuckThresholds {
  /** A PAID order with no supplier order after this long is stuck (the fulfil job should have picked it up within minutes). */
  paidWithoutSupplierOrderMs: number;
  /** A supplier order still PENDING (written before the supplier call) after this long may have crashed mid-submission. */
  pendingSupplierOrderMs: number;
  /** A SUBMITTED/CONFIRMED supplier order with no shipment after this long needs a look. */
  unshippedMs: number;
}

export const DEFAULT_STUCK: StuckThresholds = {
  paidWithoutSupplierOrderMs: 30 * 60_000,
  pendingSupplierOrderMs: 15 * 60_000,
  unshippedMs: 5 * 24 * 3_600_000,
};

export interface StuckReport {
  paidNoSupplierOrder: string[];
  pendingSupplierOrders: string[];
  unshipped: string[];
  flagged: string[];
}

/**
 * Finds orders that are not moving and raises one alert per problem. Read-only apart from alert rows: it never
 * resubmits anything, so it cannot spend money. Alerts for orders that have since moved are resolved.
 */
export async function detectStuckOrders(db: PrismaClient, now = new Date(), t: StuckThresholds = DEFAULT_STUCK): Promise<StuckReport> {
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const paid = await db.order.findMany({
    where: { status: "PAID", createdAt: { lt: ago(t.paidWithoutSupplierOrderMs) }, supplierOrders: { none: {} } },
    select: { id: true, number: true }, take: 200, orderBy: { createdAt: "asc" },
  });
  const pending = await db.supplierOrder.findMany({
    where: { status: "PENDING", updatedAt: { lt: ago(t.pendingSupplierOrderMs) }, flaggedAt: null },
    select: { id: true, orderId: true, order: { select: { number: true } } }, take: 200,
  });
  const unshipped = await db.supplierOrder.findMany({
    where: { status: { in: ["SUBMITTED", "CONFIRMED"] }, updatedAt: { lt: ago(t.unshippedMs) } },
    select: { id: true, orderId: true, order: { select: { number: true } } }, take: 200,
  });
  const flagged = await db.supplierOrder.findMany({ where: { flaggedAt: { not: null }, status: "FAILED" }, select: { id: true, orderId: true, lastError: true, order: { select: { number: true } } }, take: 200 });

  const report: StuckReport = {
    paidNoSupplierOrder: paid.map((o) => o.id),
    pendingSupplierOrders: pending.map((s) => s.id),
    unshipped: unshipped.map((s) => s.id),
    flagged: flagged.map((s) => s.id),
  };

  const open = new Set<string>();
  for (const o of paid) {
    const key = `order.stuck:paid:${o.id}`; open.add(key);
    await raiseAlert(db, { kind: "order.stuck", dedupeKey: key, subject: `Order ${o.number}`, message: `Order ${o.number} has been paid for over ${Math.round(t.paidWithoutSupplierOrderMs / 60_000)} min with no supplier order. Check spend gates and supplier connections.`, detail: { orderId: o.id } }, now);
  }
  for (const s of pending) {
    const key = `supplier-order.stuck:pending:${s.id}`; open.add(key);
    await raiseAlert(db, { kind: "supplier-order.stuck", dedupeKey: key, subject: `Order ${s.order.number}`, message: `Supplier order for ${s.order.number} has been in PENDING for over ${Math.round(t.pendingSupplierOrderMs / 60_000)} min (possible crash mid-submission). The fulfil job retries it with the same idempotency key; check the supplier if this alert persists.`, detail: { supplierOrderId: s.id, orderId: s.orderId } }, now);
  }
  for (const s of unshipped) {
    const key = `supplier-order.stuck:unshipped:${s.id}`; open.add(key);
    await raiseAlert(db, { kind: "supplier-order.stuck", dedupeKey: key, subject: `Order ${s.order.number}`, message: `Supplier order for ${s.order.number} has not shipped after ${Math.round(t.unshippedMs / 86_400_000)} days.`, detail: { supplierOrderId: s.id, orderId: s.orderId } }, now);
  }
  for (const s of flagged) {
    const key = `supplier-order.stuck:flagged:${s.id}`; open.add(key);
    await raiseAlert(db, { kind: "supplier-order.stuck", dedupeKey: key, subject: `Order ${s.order.number}`, message: `Supplier submission for ${s.order.number} failed after all retries: ${s.lastError ?? "unknown error"}. Owner action needed.`, detail: { supplierOrderId: s.id, orderId: s.orderId } }, now);
  }

  // Resolve alerts whose order has moved on.
  const stale = await db.automationAlert.findMany({ where: { kind: { in: ["order.stuck", "supplier-order.stuck"] }, resolvedAt: null }, select: { id: true, dedupeKey: true } });
  for (const a of stale) if (!open.has(a.dedupeKey)) await db.automationAlert.update({ where: { id: a.id }, data: { resolvedAt: now } });
  return report;
}
