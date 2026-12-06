import { randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type Stripe from "stripe";
import type { PreparedCheckout } from "./checkout";

export function newOrderNumber(): string {
  const d = new Date();
  const stamp = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  return `SM-${stamp}-${randomBytes(3).toString("hex").toUpperCase()}`;
}

/** Creates an unpaid order that the Stripe session will later reference. */
export async function createPendingOrder(db: PrismaClient, p: PreparedCheckout, email: string, sessionId: string, customerId?: string | null) {
  const variants = await db.variant.findMany({
    where: { id: { in: p.lines.map((l) => l.variantId) } },
    select: { id: true, productId: true },
  });
  const productOf = new Map(variants.map((v) => [v.id, v.productId]));
  return db.order.create({
    data: {
      number: newOrderNumber(),
      email,
      customerId: customerId ?? null,
      status: "PENDING_PAYMENT",
      subtotalCents: p.subtotalCents,
      shippingCents: p.shippingCents,
      totalCents: p.totalCents,
      couponCode: p.couponCode ?? null,
      discountCents: p.discountCents,
      shippingAddress: {},
      stripeSessionId: sessionId,
      items: {
        create: p.lines.map((l) => ({
          variantId: l.variantId,
          productId: productOf.get(l.variantId) ?? "",
          quantity: l.quantity,
          unitPriceCents: l.unitPriceCents,
        })),
      },
    },
  });
}

/**
 * Called from a verified Stripe webhook. Idempotent: replaying the same event
 * returns without changing state.
 */
export async function markOrderPaid(db: PrismaClient, session: Stripe.Checkout.Session): Promise<{ orderId: string; changed: boolean } | null> {
  const order = await db.order.findUnique({ where: { stripeSessionId: session.id } });
  if (!order) return null;
  if (order.status !== "PENDING_PAYMENT") return { orderId: order.id, changed: false };
  const addr = session.customer_details?.address
    ? { ...session.customer_details.address, name: session.customer_details.name ?? "", phone: session.customer_details.phone ?? "" }
    : {};
  const res = await db.order.updateMany({
    where: { id: order.id, status: "PENDING_PAYMENT" },
    data: {
      status: "PAID",
      stripePaymentIntent: typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id,
      shippingAddress: addr as object,
      email: session.customer_details?.email ?? order.email,
    },
  });
  await db.orderEvent.create({ data: { orderId: order.id, type: "PAID", message: "payment confirmed by Stripe webhook" } });
  // Defence in depth: the session was built from the same stored total, so a difference is a bug or tampering. Flag it; never block a payment already taken.
  if (typeof session.amount_total === "number" && session.amount_total !== order.totalCents) {
    await db.orderEvent.create({ data: { orderId: order.id, type: "NOTE", message: `amount paid (${session.amount_total} cents) differs from order total (${order.totalCents} cents); review before fulfilment` } });
  }
  if (res.count === 1 && order.couponCode) {
    const { redeemCoupon } = await import("../promotions/service");
    // A limited code that ran out between checkout and payment is recorded, not silently dropped.
    const ok = await redeemCoupon(db, order.couponCode);
    if (!ok) await db.orderEvent.create({ data: { orderId: order.id, type: "NOTE", message: `coupon ${order.couponCode} reached its limit before payment; review this order` } });
  }
  return { orderId: order.id, changed: res.count === 1 };
}

export async function expireOrder(db: PrismaClient, sessionId: string) {
  await db.order.updateMany({ where: { stripeSessionId: sessionId, status: "PENDING_PAYMENT" }, data: { status: "FAILED" } });
}
