import type { PrismaClient } from "@prisma/client";
import { normaliseEmail } from "../accounts/service";
import { countFailure, lockedUntil } from "../security/throttle";
import { customerTimeline, ORDER_STATUS_TEXT, shipmentView } from "../payments/tracking-view";
import { CANCELLABLE_STATUSES } from "../payments/order-state";
import { customerReturnView, RETURNABLE_ORDER_STATUSES } from "../returns/rma";

export interface TrackedOrder {
  number: string;
  status: string;
  statusText: string;
  placedAt: string;
  totalCents: number;
  refundedCents: number;
  items: { quantity: number; title: string; option: string }[];
  shipments: { statusText: string; trackingText: string }[];
  timeline: { at: string; text: string }[];
  shippingCents: number;
  taxCents: number;
  /** Order lines with ids, so a return can name them. The ids mean nothing without the order number and email. */
  lines: { id: string; quantity: number; title: string; option: string }[];
  canCancel: boolean;
  canReturn: boolean;
  cancellation: { statusText: string } | null;
  returns: { number: string; statusText: string; status: string; instructions: string | null; denyReason: string | null; refundCents: number }[];
}

export type TrackResult = { ok: true; order: TrackedOrder } | { ok: false; reason: "invalid" | "not-found" | "throttled" };

const NUMBER = /^SM-\d{8}-[0-9A-F]{6}$/;

/**
 * Looks up an order by number AND email. Only the customer-facing view is built: no shipping address, no
 * payment identifiers, no supplier names or internal notes. Failed lookups are counted per client IP.
 */
export async function lookupOrder(db: PrismaClient, input: { number: string; email: string; ip: string | null }): Promise<TrackResult> {
  const number = input.number.trim().toUpperCase();
  const email = normaliseEmail(input.email);
  if (!NUMBER.test(number) || !email.includes("@")) return { ok: false, reason: "invalid" };
  if (input.ip && (await lockedUntil(db, "track-ip", input.ip))) return { ok: false, reason: "throttled" };
  const order = await db.order.findFirst({
    where: { number, email: { equals: email, mode: "insensitive" } },
    select: {
      id: true, number: true, status: true, createdAt: true, totalCents: true, refundedCents: true, shippingCents: true, taxCents: true,
      cancellationRequests: { where: { status: { in: ["REQUESTED", "PROCESSING", "NEEDS_ATTENTION"] } }, select: { id: true }, take: 1 },
      items: { select: { id: true, quantity: true, variant: { select: { optionLabel: true, product: { select: { title: true } } } } } },
      supplierOrders: { select: { status: true, trackingStatus: true, carrier: true, trackingNumber: true } },
      events: { select: { type: true, createdAt: true }, orderBy: { createdAt: "desc" }, take: 30 },
    },
  });
  if (!order) {
    if (input.ip) await countFailure(db, "track-ip", input.ip);
    return { ok: false, reason: "not-found" };
  }
  const returns = await customerReturnView(db, order.id);
  return {
    ok: true,
    order: {
      shippingCents: order.shippingCents,
      taxCents: order.taxCents,
      lines: order.items.map((i) => ({ id: i.id, quantity: i.quantity, title: i.variant.product.title, option: i.variant.optionLabel })),
      canCancel: (CANCELLABLE_STATUSES as readonly string[]).includes(order.status) && !order.supplierOrders.some((s) => s.status === "SHIPPED") && order.cancellationRequests.length === 0,
      canReturn: RETURNABLE_ORDER_STATUSES.includes(order.status),
      cancellation: order.cancellationRequests.length > 0 ? { statusText: "Cancellation requested: we are working on it" } : null,
      returns,
      number: order.number,
      status: order.status,
      statusText: ORDER_STATUS_TEXT[order.status] ?? order.status.replaceAll("_", " ").toLowerCase(),
      placedAt: order.createdAt.toISOString(),
      totalCents: order.totalCents,
      refundedCents: order.refundedCents,
      items: order.items.map((i) => ({ quantity: i.quantity, title: i.variant.product.title, option: i.variant.optionLabel })),
      shipments: order.supplierOrders.map((s) => shipmentView(s)),
      timeline: customerTimeline(order.events).slice(0, 10).map((e) => ({ at: e.at.toISOString(), text: e.text })),
    },
  };
}
