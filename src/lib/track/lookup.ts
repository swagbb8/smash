import type { PrismaClient } from "@prisma/client";
import { normaliseEmail } from "../accounts/service";
import { countFailure, lockedUntil } from "../security/throttle";

/** Order events a customer may see, with the wording shown to them. Internal notes and supplier details are never shown. */
export const CUSTOMER_EVENT_LABELS: Record<string, string> = {
  PAID: "Payment confirmed",
  ON_HOLD: "Order on hold while we source it",
  SHIPPED: "Shipped",
  TRACKING: "Tracking updated",
  DELIVERED: "Delivered",
  REFUND: "Refund issued",
};

export interface TrackedOrder {
  number: string;
  status: string;
  placedAt: string;
  totalCents: number;
  items: { quantity: number; title: string; option: string }[];
  shipments: { status: string; carrier: string | null; trackingNumber: string | null }[];
  timeline: { at: string; label: string }[];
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
      number: true, status: true, createdAt: true, totalCents: true,
      items: { select: { quantity: true, variant: { select: { optionLabel: true, product: { select: { title: true } } } } } },
      supplierOrders: { select: { status: true, carrier: true, trackingNumber: true } },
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
      placedAt: order.createdAt.toISOString(),
      totalCents: order.totalCents,
      items: order.items.map((i) => ({ quantity: i.quantity, title: i.variant.product.title, option: i.variant.optionLabel })),
      shipments: order.supplierOrders.map((s) => ({ status: s.status, carrier: s.carrier, trackingNumber: s.trackingNumber })),
      timeline: order.events
        .filter((e) => CUSTOMER_EVENT_LABELS[e.type])
        .slice(0, 10)
        .map((e) => ({ at: e.createdAt.toISOString(), label: CUSTOMER_EVENT_LABELS[e.type] })),
    },
  };
}
