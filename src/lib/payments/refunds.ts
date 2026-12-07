import type { PrismaClient } from "@prisma/client";
import type Stripe from "stripe";
import { REFUNDABLE_STATUSES, transitionOrder, canTransition } from "./order-state";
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
}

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
  if (input.mode !== "test") throw new RefundError("refunds are only enabled in Stripe test mode in this build");
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) throw new RefundError("amount must be a positive number of cents");

  const order = await db.order.findUnique({ where: { id: input.orderId } });
  if (!order) throw new RefundError("order not found");
  if (!order.stripePaymentIntent) throw new RefundError("order has no Stripe payment intent, so it cannot be refunded here");
  if (!REFUNDABLE_STATUSES.includes(order.status)) throw new RefundError(`order is ${order.status.replace(/_/g, " ").toLowerCase()}; refunds need a shipped order`);
  const remaining = order.totalCents - order.refundedCents;
  if (input.amountCents > remaining) throw new RefundError(`refund would exceed the paid total: $${(remaining / 100).toFixed(2)} remains`);

  // Step 1: reserve. The WHERE clause re-checks the limit inside the database.
  const reserved = await db.$transaction(async (tx) => {
    const n = await tx.$executeRaw`
      UPDATE "Order" SET "refundedCents" = "refundedCents" + ${input.amountCents}
      WHERE id = ${input.orderId}
        AND "refundedCents" + ${input.amountCents} <= "totalCents"
        AND status::text IN ('PARTIALLY_SHIPPED', 'SHIPPED', 'DELIVERED', 'PARTIALLY_REFUNDED')`;
    if (n !== 1) throw new RefundError("refund would exceed the paid total, or the order changed; reload and try again");
    const refund = await tx.refund.create({
      data: { orderId: order.id, amountCents: input.amountCents, reason: input.reason || null, status: "PENDING" },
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
        metadata: { order_number: order.number },
      },
      { idempotencyKey: `refund_${reserved.id}` },
    );
  } catch (e) {
    const msg = (e as Error).message.slice(0, 500);
    await db.$transaction(async (tx) => {
      await tx.refund.update({ where: { id: reserved.id }, data: { status: "FAILED", error: msg } });
      await tx.order.update({ where: { id: order.id }, data: { refundedCents: { decrement: input.amountCents } } });
      await tx.orderEvent.create({ data: { orderId: order.id, type: "REFUND_FAILED", message: `refund of ${input.amountCents} cents refused: ${msg}` } });
    });
    throw new RefundError(`Stripe did not accept the refund: ${msg}`);
  }

  // Step 3: record success. The refund row and its event always commit, even if the status move below is refused.
  await db.$transaction(async (tx) => {
    await tx.refund.update({ where: { id: reserved.id }, data: { status: "SUCCEEDED", stripeRefundId: stripeRefund.id } });
    await tx.orderEvent.create({ data: { orderId: order.id, type: "REFUND", message: `refunded ${input.amountCents} cents (${stripeRefund.id}): ${input.reason || "no reason given"}` } });
    await queueRefundIssued(tx, { refundId: reserved.id, email: order.email });
  });
  const after = await db.order.findUniqueOrThrow({ where: { id: order.id } });
  const target = after.refundedCents >= after.totalCents ? "REFUNDED" : "PARTIALLY_REFUNDED";
  if (after.status !== target && canTransition(after.status, target)) {
    await transitionOrder(db, order.id, target);
  } else if (after.status !== target && after.status !== "PARTIALLY_REFUNDED" && after.status !== "REFUNDED") {
    // A refund landed but the order is in a state the table does not allow it to reach. Surface it.
    await db.orderEvent.create({ data: { orderId: order.id, type: "ATTENTION", message: `refund succeeded but status is ${after.status}; review the order` } });
  }
  const final = await db.order.findUniqueOrThrow({ where: { id: order.id }, select: { status: true, refundedCents: true, totalCents: true } });
  return {
    refundId: reserved.id,
    stripeRefundId: stripeRefund.id,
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
