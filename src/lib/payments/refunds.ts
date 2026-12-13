import type { PrismaClient } from "@prisma/client";
import type Stripe from "stripe";
import { CANCELLABLE_STATUSES, REFUNDABLE_STATUSES, transitionOrder, canTransition } from "./order-state";
import { getSupportPolicy } from "../support/policy";
import { queueRefundIssued } from "../email/events";

export class RefundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RefundError";
  }
}

/** The one Stripe call a refund needs. Tests pass a fake; production passes the Stripe client. */
export interface RefundGateway {
  refunds: { create(params: Stripe.RefundCreateParams, options?: Stripe.RequestOptions): Promise<Pick<Stripe.Refund, "id" | "status">> };
}

export interface IssueRefundInput {
  orderId: string;
  amountCents: number;
  reason: string;
  /** Stripe mode from the key prefix. Only "test" can issue refunds in this build. */
  mode: "test" | "live" | "none";
  /** Resolved only after the mode check, so a live client is never even constructed for a refused refund. */
  gateway: () => RefundGateway;
  /** What triggered the refund. Recorded on the Refund row so reports can tell them apart. */
  source?: RefundSource;
  sourceId?: string;
}

/** A Stripe failure that does not prove the refund was refused (timeout, 5xx, dropped connection). */
export function isAmbiguousStripeError(e: unknown): boolean {
  const err = e as { type?: string; statusCode?: number; code?: string; name?: string } | null;
  if (!err) return false;
  if (err.type === "StripeConnectionError" || err.type === "StripeAPIError" || err.name === "StripeConnectionError") return true;
  if (typeof err.statusCode === "number" && err.statusCode >= 500) return true;
  return typeof err.code === "string" && ["ECONNRESET", "ETIMEDOUT", "ECONNABORTED", "EPIPE"].includes(err.code);
}

export type RefundSource = "MANUAL" | "CANCELLATION" | "RETURN";

export interface IssueRefundResult {
  refundId: string;
  stripeRefundId: string;
  orderStatus: string;
  refundedCents: number;
  remainingCents: number;
}

/**
 * Refunds part or all of an order. Order of operations:
 *  1. Validate, then reserve the amount in the database (guarded, so two refunds cannot exceed the total).
 *  2. Call Stripe with an idempotency key tied to the Refund row, so a retry cannot refund twice.
 *  3. Record success, or release the reservation if Stripe refuses.
 * The customer-visible status moves only after Stripe confirms.
 */
export async function issueRefund(db: PrismaClient, input: IssueRefundInput): Promise<IssueRefundResult> {
  // Live refunds need the same owner authorisation as live checkout (ALLOW_LIVE_STRIPE=true on the host).
  if (input.mode === "live" && process.env.ALLOW_LIVE_STRIPE !== "true") throw new RefundError("refunds are only enabled in Stripe test mode until live payments are authorised");
  if (input.mode !== "test" && input.mode !== "live") throw new RefundError("Stripe is not configured");
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) throw new RefundError("amount must be a positive number of cents");

  const order = await db.order.findUnique({ where: { id: input.orderId } });
  if (!order) throw new RefundError("order not found");
  if (!order.stripePaymentIntent) throw new RefundError("order has no Stripe payment intent, so it cannot be refunded here");
  // Which statuses may take this refund. Shipped states always can. A CANCELLED order can be refunded up to what is
  // still unrefunded. Before shipment only a PARTIAL refund is allowed, and only when the owner policy opts in:
  // returning everything before shipment is a cancellation, which also stops the supplier order.
  const preShip = (CANCELLABLE_STATUSES as readonly string[]).includes(order.status);
  const policy = await getSupportPolicy(db);
  const allowedStatuses: string[] = [...REFUNDABLE_STATUSES, "CANCELLED", ...(policy.allowPreShipPartialRefund ? CANCELLABLE_STATUSES : [])];
  if (!allowedStatuses.includes(order.status)) throw new RefundError(`order is ${order.status.replace(/_/g, " ").toLowerCase()}; refunds need a shipped order`);
  const remaining = order.totalCents - order.refundedCents;
  if (input.amountCents > remaining) throw new RefundError(`refund would exceed the paid total: $${(remaining / 100).toFixed(2)} remains`);
  if (preShip && input.amountCents >= remaining) throw new RefundError("a full refund before shipment must be a cancellation, so the supplier order is stopped too");
  const source = input.source ?? "MANUAL";

  // Step 1: reserve. The WHERE clause re-checks the limit and the status inside the database.
  const reserved = await db.$transaction(async (tx) => {
    const n = await tx.$executeRaw`
      UPDATE "Order" SET "refundedCents" = "refundedCents" + ${input.amountCents}
      WHERE id = ${input.orderId}
        AND "refundedCents" + ${input.amountCents} <= "totalCents" - (CASE WHEN status::text = ANY(${[...CANCELLABLE_STATUSES]}::text[]) THEN 1 ELSE 0 END)
        AND status::text = ANY(${allowedStatuses}::text[])`;
    if (n !== 1) throw new RefundError("refund would exceed the paid total, or the order changed; reload and try again");
    const refund = await tx.refund.create({
      data: { orderId: order.id, amountCents: input.amountCents, reason: input.reason || null, status: "PENDING", source, sourceId: input.sourceId ?? null },
    });
    await tx.orderEvent.create({ data: { orderId: order.id, type: "REFUND_PENDING", message: `refund of ${input.amountCents} cents reserved: ${input.reason || "no reason given"}` } });
    return refund;
  });

  // Step 2: Stripe. Never inside the database transaction.
  let stripeRefund: Pick<Stripe.Refund, "id" | "status">;
  try {
    stripeRefund = await input.gateway().refunds.create(
      {
        payment_intent: order.stripePaymentIntent,
        amount: input.amountCents,
        reason: "requested_by_customer",
        metadata: { order_number: order.number, refund_id: reserved.id },
      },
      { idempotencyKey: `refund_${reserved.id}` },
    );
  } catch (e) {
    const msg = (e as Error).message.slice(0, 500);
    if (isAmbiguousStripeError(e)) {
      // Stripe may have processed it. Keep the reservation and the PENDING row; reconcilePendingRefunds settles it.
      await db.refund.update({ where: { id: reserved.id }, data: { error: msg } });
      await db.orderEvent.create({ data: { orderId: order.id, type: "REFUND_PENDING", message: `refund of ${input.amountCents} cents is unconfirmed (${msg}); it will be reconciled with Stripe` } });
      throw new RefundError(`Stripe did not confirm the refund (${msg}). It stays reserved and will be reconciled automatically.`);
    }
    await releaseFailedRefund(db, reserved.id, order.id, input.amountCents, msg);
    throw new RefundError(`Stripe did not accept the refund: ${msg}`);
  }

  // Step 3: record success.
  return finalizeRefundSuccess(db, { id: reserved.id, orderId: order.id, amountCents: input.amountCents, reason: input.reason }, stripeRefund.id);
}

/** Marks a reserved refund FAILED and gives its cents back. Only call when Stripe definitely did not create the refund. */
export async function releaseFailedRefund(db: PrismaClient, refundId: string, orderId: string, amountCents: number, msg: string): Promise<void> {
  await db.$transaction(async (tx) => {
    const n = await tx.refund.updateMany({ where: { id: refundId, status: "PENDING" }, data: { status: "FAILED", error: msg } });
    if (n.count !== 1) return; // already settled by another writer; never release twice
    await tx.order.update({ where: { id: orderId }, data: { refundedCents: { decrement: amountCents } } });
    await tx.orderEvent.create({ data: { orderId, type: "REFUND_FAILED", message: `refund of ${amountCents} cents refused: ${msg}` } });
  });
}

/**
 * Settles a PENDING refund as SUCCEEDED, then moves the order status when the table allows it. Idempotent:
 * only the writer that flips PENDING to SUCCEEDED records the event, so a replay changes nothing.
 */
export async function finalizeRefundSuccess(
  db: PrismaClient,
  refund: { id: string; orderId: string; amountCents: number; reason?: string | null },
  stripeRefundId: string,
): Promise<IssueRefundResult> {
  const flipped = await db.$transaction(async (tx) => {
    const n = await tx.refund.updateMany({ where: { id: refund.id, status: "PENDING" }, data: { status: "SUCCEEDED", stripeRefundId, error: null } });
    if (n.count === 1) {
      await tx.orderEvent.create({ data: { orderId: refund.orderId, type: "REFUND", message: `refunded ${refund.amountCents} cents (${stripeRefundId}): ${refund.reason || "no reason given"}` } });
      // The customer email is an outbox row in the same transaction: written only by the writer that settled the refund.
      const { email } = await tx.order.findUniqueOrThrow({ where: { id: refund.orderId }, select: { email: true } });
      await queueRefundIssued(tx, { refundId: refund.id, email });
    }
    return n.count === 1;
  });
  const after = await db.order.findUniqueOrThrow({ where: { id: refund.orderId } });
  if (flipped) {
    const target = after.refundedCents >= after.totalCents ? "REFUNDED" : "PARTIALLY_REFUNDED";
    const inert = after.status === "CANCELLED" || (CANCELLABLE_STATUSES as readonly string[]).includes(after.status); // cancelled or not yet shipped: status stays
    if (inert) {
      // nothing to move
    } else if (after.status !== target && canTransition(after.status, target)) {
      await transitionOrder(db, refund.orderId, target);
    } else if (after.status !== target && after.status !== "PARTIALLY_REFUNDED" && after.status !== "REFUNDED") {
      // A refund landed but the order is in a state the table does not allow it to reach. Surface it.
      await db.orderEvent.create({ data: { orderId: refund.orderId, type: "ATTENTION", message: `refund succeeded but status is ${after.status}; review the order` } });
    }
  }
  const final = await db.order.findUniqueOrThrow({ where: { id: refund.orderId }, select: { status: true, refundedCents: true, totalCents: true } });
  const row = await db.refund.findUniqueOrThrow({ where: { id: refund.id }, select: { stripeRefundId: true } });
  return {
    refundId: refund.id,
    stripeRefundId: row.stripeRefundId ?? stripeRefundId,
    orderStatus: final.status,
    refundedCents: final.refundedCents,
    remainingCents: final.totalCents - final.refundedCents,
  };
}

/** Refund amounts are whole cents above zero. NaN, fractions and negatives are refused. */
export function refundAmountProblem(amountCents: number): string | null {
  return Number.isSafeInteger(amountCents) && amountCents > 0 ? null : "invalid refund amount";
}

/**
 * Reserves refund cents on the order in one conditional UPDATE, before Stripe is called. Two concurrent
 * refunds cannot both pass the check. Returns null when the amount would exceed what was paid.
 */
export async function reserveRefund(db: PrismaClient, orderId: string, amountCents: number) {
  const rows = await db.$queryRaw<{ refundedCents: number; totalCents: number }[]>`
    UPDATE "Order" SET "refundedCents" = "refundedCents" + ${amountCents}
    WHERE id = ${orderId}
      AND "stripePaymentIntent" IS NOT NULL
      AND "refundedCents" + ${amountCents} <= "totalCents"
    RETURNING "refundedCents", "totalCents"`;
  return rows[0] ?? null;
}

/** Gives back a reservation when Stripe rejects the refund. */
export async function releaseRefund(db: PrismaClient, orderId: string, amountCents: number): Promise<void> {
  await db.$executeRaw`UPDATE "Order" SET "refundedCents" = "refundedCents" - ${amountCents} WHERE id = ${orderId}`;
}
