import { randomBytes } from "node:crypto";
import type { OrderStatus, Prisma, PrismaClient } from "@prisma/client";
import type Stripe from "stripe";
import type { PreparedCheckout } from "./checkout";
import { canTransition, transitionOrder, type OrderDb } from "./order-state";
import { recordEstimatedProfit } from "../finance/profit";
import { stateFromAddress } from "../checkout/tax";
import { queueLatePaymentNotice, queueOrderConfirmation } from "../email/events";
import { raiseOwnerAlert } from "../email/owner-alerts";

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
      taxCents: p.taxCents ?? 0,
      totalCents: p.totalCents,
      shippingSource: p.shippingSource ?? null,
      shippingWeightG: p.shippingWeightG ?? null,
      taxMode: p.taxMode ?? null,
      taxJurisdiction: p.taxJurisdiction ?? null,
      taxRateBps: p.taxRateBps ?? null,
      taxStatus: p.taxStatus ?? null,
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

export interface MarkPaidOptions {
  /** Test seam: runs after every write of the payment transaction, so a throw here must roll all of them back. */
  afterWrites?: () => Promise<void>;
}

/**
 * Called from a verified Stripe webhook. The order status change, its event and the coupon redemption
 * commit together or not at all. Replaying the same session returns changed: false without new writes.
 * An order that already expired (FAILED) is not silently revived: the payment is recorded as ATTENTION.
 */
export async function markOrderPaid(db: PrismaClient, session: Stripe.Checkout.Session, opts: MarkPaidOptions = {}): Promise<{ orderId: string; changed: boolean } | null> {
  const found = await db.order.findUnique({ where: { stripeSessionId: session.id }, select: { id: true } });
  if (!found) return null;
  const addr = session.customer_details?.address
    ? { ...session.customer_details.address, name: session.customer_details.name ?? "", phone: session.customer_details.phone ?? "" }
    : {};
  const paymentIntent = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id;
  const email = session.customer_details?.email ?? undefined;

  let lateOrder: { id: string; number: string } | null = null;
  const result = await db.$transaction(async (tx) => {
    const order = await tx.order.findUniqueOrThrow({ where: { id: found.id }, select: { id: true, number: true, status: true, email: true, couponCode: true, totalCents: true, taxCents: true, taxMode: true, taxJurisdiction: true } });
    if (order.status === "FAILED" || order.status === "EXPIRED") {
      lateOrder = { id: order.id, number: order.number };
      await tx.orderEvent.create({ data: { orderId: order.id, type: "ATTENTION", message: "payment received for a checkout that already expired; review before fulfilling" } });
      await queueLatePaymentNotice(tx, { orderId: order.id, email: email ?? order.email });
      return { orderId: order.id, changed: false };
    }
    if (order.status !== "PENDING_PAYMENT") return { orderId: order.id, changed: false };

    // Stripe Tax: the tax is only known once Stripe has the address. It is added to the stored total so
    // refunds, profit and the amount check below all use what the customer really paid.
    const stripeTaxCents = order.taxMode === "STRIPE_TAX" && typeof session.total_details?.amount_tax === "number" && session.total_details.amount_tax >= 0 ? session.total_details.amount_tax : null;
    const expectedTotal = stripeTaxCents === null ? order.totalCents : order.totalCents + stripeTaxCents;
    const t = await transitionOrder(tx, order.id, "PAID", {
      type: "PAID",
      message: "payment confirmed by Stripe webhook",
      data: {
        ...(stripeTaxCents === null ? {} : { taxCents: stripeTaxCents, totalCents: expectedTotal, taxStatus: "STRIPE_CALCULATED" }),
        stripePaymentIntent: paymentIntent ?? null,
        shippingAddress: addr as Prisma.InputJsonValue,
        email: email ?? order.email,
      },
    });
    if (!t.changed) return { orderId: order.id, changed: false }; // a concurrent delivery won the race

    // Defence in depth: the session was built from the stored total, so a difference is a bug or tampering.
    // Flag it for review; never block a payment already taken.
    if (typeof session.amount_total === "number" && session.amount_total !== expectedTotal) {
      await tx.orderEvent.create({ data: { orderId: order.id, type: "NOTE", message: `amount paid (${session.amount_total} cents) differs from order total (${expectedTotal} cents); review before fulfilment` } });
    }
    if (order.taxMode === "TABLE" && order.taxJurisdiction) {
      // The buyer picked a state in the cart; Stripe collected the real address. Flag a different state.
      const paidState = stateFromAddress(session.customer_details?.address);
      if (paidState && `US-${paidState}` !== order.taxJurisdiction) {
        await tx.orderEvent.create({ data: { orderId: order.id, type: "ATTENTION", message: `sales tax was quoted for ${order.taxJurisdiction} but the shipping address is in ${paidState}; review the tax charged` } });
      }
    }
    if (order.couponCode) {
      const { redeemCoupon } = await import("../promotions/service");
      // A limited code that ran out between checkout and payment is recorded, not silently dropped.
      const ok = await redeemCoupon(tx, order.couponCode);
      if (!ok) await tx.orderEvent.create({ data: { orderId: order.id, type: "NOTE", message: `coupon ${order.couponCode} reached its limit before payment; review this order` } });
    }
    // The confirmation email is one outbox row written in this transaction: it exists if and only if the payment commits.
    await queueOrderConfirmation(tx, { orderId: order.id, email: email ?? order.email });
    if (opts.afterWrites) await opts.afterWrites();
    return { orderId: order.id, changed: true };
  });
  if (lateOrder) {
    const l = lateOrder as { id: string; number: string };
    await raiseOwnerAlert(db, { kind: "order.failed", dedupeKey: `order.failed:late-payment:${l.id}`, subject: `Order ${l.number} was paid after its checkout expired`, message: `Money was taken for an order that had already failed. Review it: fulfil it by hand or refund it.` });
  }
  if (result.changed) {
    // The profit estimate is fixed at the moment of sale. It runs after the payment commits, so a
    // failure here is recorded and can never undo the payment.
    try {
      await recordEstimatedProfit(db, result.orderId);
    } catch (e) {
      await db.orderEvent.create({ data: { orderId: result.orderId, type: "NOTE", message: `profit estimate not recorded: ${(e as Error).message}` } });
    }
  }
  return result;
}

/** Marks an unpaid checkout as EXPIRED because Stripe expired the session. Paid or already-failed orders are left alone. */
export async function expireOrder(db: OrderDb, sessionId: string): Promise<{ found: boolean; changed: boolean; status?: OrderStatus }> {
  const order = await db.order.findUnique({ where: { stripeSessionId: sessionId }, select: { id: true, status: true } });
  if (!order) return { found: false, changed: false };
  if (!canTransition(order.status, "EXPIRED")) return { found: true, changed: false, status: order.status };
  const t = await transitionOrder(db, order.id, "EXPIRED", { type: "EXPIRED", message: "checkout session expired before payment" });
  return { found: true, changed: t.changed, status: t.to };
}
