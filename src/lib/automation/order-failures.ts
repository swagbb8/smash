import type { PrismaClient } from "@prisma/client";
import { raiseAlert } from "./alerts";

/** Order events that mean the order failed at some stage and the owner should look. */
export const FAILURE_EVENT_TYPES: Record<string, string> = {
  SUPPLIER_FAILED: "supplier submission failed",
  ATTENTION: "needs owner action",
  ON_HOLD: "put on hold (no in-stock supplier)",
  SUPPLIER_HELD: "held by a spend gate",
  REFUND_FAILED: "refund failed",
  AWAITING_APPROVAL: "held for approval by an automation limit",
};

/** Order statuses that mean the earlier failure was overcome, so its alert can close. */
const RECOVERED = ["SUBMITTED_TO_SUPPLIER", "PARTIALLY_SHIPPED", "SHIPPED", "DELIVERED"];

/**
 * Raises one needs-attention alert per (order, failure stage) for recent failure events, and closes alerts for
 * orders that have since recovered (refund failures stay open until acknowledged). Safe to run often:
 * alerts are deduplicated by key, so a repeat only bumps the count.
 */
export async function scanOrderFailures(db: PrismaClient, now = new Date(), lookbackMs = 48 * 3_600_000) {
  const events = await db.orderEvent.findMany({
    where: { type: { in: Object.keys(FAILURE_EVENT_TYPES) }, createdAt: { gte: new Date(now.getTime() - lookbackMs) } },
    select: { orderId: true, type: true, message: true, createdAt: true, order: { select: { number: true, status: true } } },
    orderBy: { createdAt: "desc" },
    take: 500,
  });
  const seen = new Set<string>();
  let raised = 0;
  for (const e of events) {
    const key = `order.failed:${e.orderId}:${e.type}`;
    if (seen.has(key)) continue; // newest event per (order, stage) only
    seen.add(key);
    if (RECOVERED.includes(e.order.status) && e.type !== "REFUND_FAILED") continue;
    const existing = await db.automationAlert.findFirst({ where: { dedupeKey: key }, orderBy: { createdAt: "desc" } });
    // Already alerted for this exact event (open or acknowledged): do not reopen or bump.
    if (existing && existing.lastSeenAt >= e.createdAt) continue;
    await raiseAlert(db, {
      kind: "order.failed", severity: "needs_attention", dedupeKey: key, subject: `Order ${e.order.number}`,
      message: `Order ${e.order.number}: ${FAILURE_EVENT_TYPES[e.type]}. ${e.message}`.slice(0, 1000),
      detail: { orderId: e.orderId, stage: e.type },
    }, now);
    raised++;
  }
  // Close alerts for orders that recovered.
  const open = await db.automationAlert.findMany({ where: { kind: "order.failed", resolvedAt: null }, select: { id: true, dedupeKey: true } });
  let resolved = 0;
  for (const a of open) {
    const [, orderId, stage] = a.dedupeKey.split(":");
    if (stage === "REFUND_FAILED") continue;
    const o = await db.order.findUnique({ where: { id: orderId }, select: { status: true } });
    if (!o || RECOVERED.includes(o.status)) {
      await db.automationAlert.update({ where: { id: a.id }, data: { resolvedAt: now } });
      resolved++;
    }
  }
  return { raised, resolved };
}
