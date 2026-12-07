import type { PrismaClient } from "@prisma/client";
import type Stripe from "stripe";
import { finalizeRefundSuccess, isAmbiguousStripeError, releaseFailedRefund } from "./refunds";

/**
 * Settles refunds stuck in PENDING: the amount was reserved and Stripe was called, but the outcome was never
 * recorded (process crash, timeout, ambiguous Stripe error). Never creates a second refund:
 *  1. Ask Stripe for the refunds on the payment intent and match ours by metadata.refund_id.
 *  2. A match settles the row from Stripe's own status.
 *  3. No match: re-send the create with the SAME idempotency key while Stripe still remembers it (under 23 hours).
 *     Past that window the list lookup in step 1 is the proof that nothing was created, so a new key is used.
 * A definitive Stripe refusal releases the reservation. An ambiguous error leaves the row PENDING for the next sweep.
 */
export interface ReconcileGateway {
  refunds: {
    list(params: Stripe.RefundListParams): Promise<{ data: Pick<Stripe.Refund, "id" | "status" | "amount" | "metadata">[] }>;
    create(params: Stripe.RefundCreateParams, options?: Stripe.RequestOptions): Promise<Pick<Stripe.Refund, "id" | "status">>;
  };
}

export const RECONCILE_GRACE_MS = 5 * 60_000;
export const IDEMPOTENCY_SAFE_MS = 23 * 60 * 60_000;
export const MAX_RECONCILE_ATTEMPTS = 20;

export interface ReconcileReport { checked: number; settled: number; released: number; stillPending: number; flagged: number; errors: string[] }

export async function reconcilePendingRefunds(
  db: PrismaClient,
  opts: { mode: "test" | "live" | "none"; gateway: () => ReconcileGateway; now?: Date },
): Promise<ReconcileReport> {
  const now = opts.now ?? new Date();
  const report: ReconcileReport = { checked: 0, settled: 0, released: 0, stillPending: 0, flagged: 0, errors: [] };
  // Same safety rule as issueRefund: this build only talks to Stripe test mode.
  if (opts.mode !== "test") return report;
  const rows = await db.refund.findMany({
    where: { status: "PENDING", createdAt: { lt: new Date(now.getTime() - RECONCILE_GRACE_MS) } },
    orderBy: { createdAt: "asc" },
    take: 50,
  });
  for (const r of rows) {
    report.checked++;
    try {
      const order = await db.order.findUniqueOrThrow({ where: { id: r.orderId }, select: { number: true, stripePaymentIntent: true } });
      if (!order.stripePaymentIntent) {
        await releaseFailedRefund(db, r.id, r.orderId, r.amountCents, "no payment intent to refund against");
        report.released++;
        continue;
      }
      const stripe = opts.gateway();
      const listed = await stripe.refunds.list({ payment_intent: order.stripePaymentIntent, limit: 100 });
      // Match by our row id; for rows created before the metadata existed, fall back to an unclaimed refund of the same amount.
      const claimed = new Set((await db.refund.findMany({ where: { stripeRefundId: { not: null }, orderId: r.orderId }, select: { stripeRefundId: true } })).map((x) => x.stripeRefundId));
      const found = listed.data.find((x) => x.metadata?.refund_id === r.id)
        ?? listed.data.find((x) => !x.metadata?.refund_id && x.amount === r.amountCents && !claimed.has(x.id));
      let outcome: { id: string; status: string | null } | null = found ? { id: found.id, status: found.status ?? null } : null;
      if (!outcome) {
        const age = now.getTime() - r.createdAt.getTime();
        const key = age < IDEMPOTENCY_SAFE_MS ? `refund_${r.id}` : `refund_${r.id}_recover`;
        try {
          const created = await stripe.refunds.create(
            { payment_intent: order.stripePaymentIntent, amount: r.amountCents, reason: "requested_by_customer", metadata: { order_number: order.number, refund_id: r.id } },
            { idempotencyKey: key },
          );
          outcome = { id: created.id, status: created.status ?? null };
        } catch (e) {
          const msg = (e as Error).message.slice(0, 500);
          if (isAmbiguousStripeError(e)) {
            await db.refund.update({ where: { id: r.id }, data: { error: msg, reconcileAttempts: { increment: 1 }, lastReconcileAt: now } });
            report.stillPending++;
            continue;
          }
          await releaseFailedRefund(db, r.id, r.orderId, r.amountCents, msg);
          report.released++;
          continue;
        }
      }
      if (outcome.status === "failed" || outcome.status === "canceled") {
        await releaseFailedRefund(db, r.id, r.orderId, r.amountCents, `Stripe refund ${outcome.id} ${outcome.status}`);
        report.released++;
      } else if (outcome.status === "pending" || outcome.status === "requires_action") {
        // Stripe has it and it is in flight. Record it as ours but let the next sweep see it finish.
        await db.refund.update({ where: { id: r.id }, data: { stripeRefundId: outcome.id, reconcileAttempts: { increment: 1 }, lastReconcileAt: now } }).catch(() => {});
        report.stillPending++;
      } else {
        await finalizeRefundSuccess(db, r, outcome.id);
        report.settled++;
      }
    } catch (e) {
      report.errors.push(`${r.id}: ${(e as Error).message.slice(0, 200)}`);
      await db.refund.update({ where: { id: r.id }, data: { reconcileAttempts: { increment: 1 }, lastReconcileAt: now } }).catch(() => {});
    }
  }
  // A refund that cannot be settled after many sweeps needs a human.
  const stuck = await db.refund.findMany({ where: { status: "PENDING", reconcileAttempts: { gte: MAX_RECONCILE_ATTEMPTS } }, select: { id: true, orderId: true, amountCents: true } });
  for (const r of stuck) {
    const exists = await db.orderEvent.findFirst({ where: { orderId: r.orderId, type: "ATTENTION", message: { contains: r.id } }, select: { id: true } });
    if (!exists) {
      await db.orderEvent.create({ data: { orderId: r.orderId, type: "ATTENTION", message: `refund ${r.id} (${r.amountCents} cents) is still unconfirmed after ${MAX_RECONCILE_ATTEMPTS} checks; check Stripe by hand` } });
      report.flagged++;
    }
  }
  return report;
}
