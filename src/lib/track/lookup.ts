import type { PrismaClient } from "@prisma/client";
import { normaliseEmail } from "../accounts/service";
import { countFailure, lockedUntil } from "../security/throttle";
import { customerTimeline, ORDER_STATUS_TEXT, shipmentView } from "../payments/tracking-view";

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
      number: true, status: true, createdAt: true, totalCents: true, refundedCents: true,
      items: { select: { quantity: true, variant: { select: { optionLabel: true, product: { select: { title: true } } } } } },
      supplierOrders: { select: { status: true, trackingStatus: true, carrier: true, trackingNumber: true } },
      events: { select: { type: true, createdAt: true }, orderBy: { createdAt: "desc" }, take: 30 },
    },
  });
  if (!order) {
    if (input.ip) await countFailure(db, "track-ip", input.ip);
    return { ok: false, reason: "not-found" };
  }
  return {
    ok: true,
    order: {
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
