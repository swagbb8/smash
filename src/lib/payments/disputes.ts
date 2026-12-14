// Chargebacks (Stripe disputes). The money side is already booked from Stripe's balance transactions (stripe-sync.ts) and
// open disputes are subtracted from spendable money (finance/sweep.ts). This adds the operational side: the owner is
// alerted with the response deadline, and an order that has not gone to a supplier yet is held so no supplier money is
// spent on goods the customer is disputing.
import type { PrismaClient } from "@prisma/client";
import type Stripe from "stripe";
import { raiseAlert } from "../automation/alerts";

/** True while a chargeback on this order is open (opened and not yet closed). */
export async function hasOpenDispute(db: PrismaClient, orderId: string): Promise<boolean> {
  const last = await db.orderEvent.findFirst({ where: { orderId, type: { in: ["DISPUTE_OPENED", "DISPUTE_CLOSED"] } }, orderBy: { createdAt: "desc" }, select: { type: true } });
  return last?.type === "DISPUTE_OPENED";
}

const HOLDABLE = new Set(["PAID", "AWAITING_APPROVAL"]);
const usd = (c: number) => `$${(c / 100).toFixed(2)}`;

export async function handleDispute(db: PrismaClient, type: string, d: Stripe.Dispute, now = new Date()): Promise<{ status: "PROCESSED" | "IGNORED"; detail?: string }> {
  const pi = typeof d.payment_intent === "string" ? d.payment_intent : d.payment_intent?.id ?? null;
  const order = pi ? await db.order.findFirst({ where: { stripePaymentIntent: pi } }) : null;
  const label = order ? `order ${order.number}` : `charge ${typeof d.charge === "string" ? d.charge : d.charge?.id ?? "unknown"}`;
  const dueBy = d.evidence_details?.due_by ? new Date(d.evidence_details.due_by * 1000).toLocaleDateString("en-US", { timeZone: "America/Chicago" }) : null;

  if (type === "charge.dispute.created") {
    let held = false;
    if (order && HOLDABLE.has(order.status)) {
      const r = await db.order.updateMany({ where: { id: order.id, status: order.status }, data: { status: "ON_HOLD" } });
      held = r.count === 1;
    }
    const sent = order ? await db.supplierOrder.count({ where: { orderId: order.id } }) : 0;
    if (order) {
      await db.orderEvent.create({ data: { orderId: order.id, type: "DISPUTE_OPENED", message: `Chargeback opened for ${usd(d.amount)} (${d.reason}).${held ? " Order held: nothing is sent to a supplier while it is open." : ""}` } });
    }
    await raiseAlert(db, {
      kind: "payment.dispute", severity: "needs_attention", dedupeKey: `dispute:${d.id}`,
      subject: `Chargeback on ${label}: ${usd(d.amount)}`,
      message: `The customer's bank opened a ${d.reason.replace(/_/g, " ")} dispute for ${usd(d.amount)}.${dueBy ? ` Respond in Stripe (Payments, Disputes) by ${dueBy}.` : ""}${held ? " The order is on hold." : sent ? " The order was already sent to the supplier; check whether it can still be stopped." : ""}`,
      detail: { disputeId: d.id, orderId: order?.id ?? null, held },
    }, now);
    return { status: "PROCESSED", detail: held ? "order held" : "alerted" };
  }

  if (type === "charge.dispute.closed") {
    const won = d.status === "won" || d.status === "warning_closed";
    if (order) {
      await db.orderEvent.create({ data: { orderId: order.id, type: "DISPUTE_CLOSED", message: `Chargeback closed: ${d.status.replace(/_/g, " ")}.` } });
      // Released only if the dispute itself put it on hold and the business kept the money.
      const heldByDispute = await db.orderEvent.findFirst({ where: { orderId: order.id, type: "DISPUTE_OPENED", message: { contains: "Order held" } } });
      if (won && heldByDispute && order.status === "ON_HOLD") {
        await db.order.updateMany({ where: { id: order.id, status: "ON_HOLD" }, data: { status: "PAID" } });
        await db.orderEvent.create({ data: { orderId: order.id, type: "RELEASED", message: "Dispute won: order released for fulfilment." } });
      }
    }
    await db.automationAlert.updateMany({ where: { dedupeKey: `dispute:${d.id}`, resolvedAt: null }, data: { resolvedAt: now } });
    if (!won) {
      await raiseAlert(db, {
        kind: "payment.dispute", severity: "needs_attention", dedupeKey: `dispute-lost:${d.id}`,
        subject: `Chargeback lost on ${label}`,
        message: `The dispute for ${usd(d.amount)} closed as ${d.status.replace(/_/g, " ")}. The money has gone back to the customer; cancel the order if it has not shipped.`,
        detail: { disputeId: d.id, orderId: order?.id ?? null },
      }, now);
    }
    return { status: "PROCESSED", detail: d.status };
  }
  return { status: "IGNORED", detail: `dispute event ${type}` };
}
