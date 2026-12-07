import type { OrderStatus, Prisma, PrismaClient } from "@prisma/client";
import { queueOrderCancelled } from "../email/events";

/** Anything that can run an order write: the root client or an open interactive transaction. */
export type OrderDb = PrismaClient | Prisma.TransactionClient;

/**
 * The only legal order status changes. Anything not listed is refused.
 * Notes on names: the fulfilling state is SUBMITTED_TO_SUPPLIER (there is no FULFILLING value; it would
 * duplicate this one). An expired checkout session ends in EXPIRED; FAILED is reserved for a payment that
 * did not complete. Refunds that need a status change are only allowed from shipped states. A cancellation
 * (CANCELLED) is allowed only before anything has shipped, and CANCELLED is terminal.
 */
export const ORDER_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  PENDING_PAYMENT: ["PAID", "FAILED", "EXPIRED"],
  PAID: ["SUBMITTED_TO_SUPPLIER", "ON_HOLD", "AWAITING_APPROVAL", "PARTIALLY_SHIPPED", "SHIPPED", "DELIVERED", "CANCELLED"],
  SUBMITTED_TO_SUPPLIER: ["ON_HOLD", "PARTIALLY_SHIPPED", "SHIPPED", "DELIVERED", "CANCELLED"],
  ON_HOLD: ["PAID", "SUBMITTED_TO_SUPPLIER", "AWAITING_APPROVAL", "CANCELLED"],
  // Held by an automation limit (src/lib/automation/limits.ts). Only the owner's approval moves it back to PAID.
  AWAITING_APPROVAL: ["PAID", "ON_HOLD", "CANCELLED"],
  PARTIALLY_SHIPPED: ["SHIPPED", "DELIVERED", "PARTIALLY_REFUNDED", "REFUNDED"],
  SHIPPED: ["DELIVERED", "PARTIALLY_REFUNDED", "REFUNDED"],
  DELIVERED: ["PARTIALLY_REFUNDED", "REFUNDED"],
  PARTIALLY_REFUNDED: ["REFUNDED"],
  REFUNDED: [],
  FAILED: [],
  EXPIRED: [],
  CANCELLED: [],
};

/** States from which a refund may be issued (any shipped state, including a partial refund already made). */
export const REFUNDABLE_STATUSES: readonly OrderStatus[] = ["PARTIALLY_SHIPPED", "SHIPPED", "DELIVERED", "PARTIALLY_REFUNDED"];

/** Orders that have not shipped and whose payment is still held: money may be returned in full by cancelling. */
export const CANCELLABLE_STATUSES: readonly OrderStatus[] = ["PAID", "ON_HOLD", "SUBMITTED_TO_SUPPLIER"];

/** Strict check: a self-transition is not a transition. transitionOrder treats it as a no-op instead. */
export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ORDER_TRANSITIONS[from].includes(to);
}

/** Every status that may legally move to `to`. Used to guard writes that bypass transitionOrder. */
export function statesThatCanMoveTo(to: OrderStatus): OrderStatus[] {
  return (Object.keys(ORDER_TRANSITIONS) as OrderStatus[]).filter((from) => canTransition(from, to));
}

export class IllegalOrderTransitionError extends Error {
  constructor(public readonly from: OrderStatus, public readonly to: OrderStatus, public readonly orderId: string) {
    super(`illegal order transition ${from} -> ${to} (order ${orderId})`);
    this.name = "IllegalOrderTransitionError";
  }
}

export interface TransitionOptions {
  /** Event type recorded when the status actually changes. Defaults to the new status. */
  type?: string;
  /** Event message recorded when the status actually changes. No event is written otherwise. */
  message?: string;
  /** Extra columns written in the same UPDATE as the status. */
  data?: Omit<Prisma.OrderUpdateManyMutationInput, "status">;
}

export interface TransitionResult {
  changed: boolean;
  from: OrderStatus;
  to: OrderStatus;
}

/**
 * Moves an order to `to`. The UPDATE is guarded by the current status, so two writers cannot both
 * win. Same-state calls change nothing. Illegal moves throw before any write happens.
 * Run inside a transaction when the caller has other writes that must stay in step with this one.
 */
export async function transitionOrder(db: OrderDb, orderId: string, to: OrderStatus, opts: TransitionOptions = {}): Promise<TransitionResult> {
  const current = await db.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
  const from = current.status;
  if (from === to) return { changed: false, from, to };
  if (!canTransition(from, to)) throw new IllegalOrderTransitionError(from, to, orderId);

  const res = await db.order.updateMany({ where: { id: orderId, status: from }, data: { ...opts.data, status: to } });
  if (res.count !== 1) {
    // Another writer moved the order first. That is fine only if it reached the same target.
    const latest = await db.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
    if (latest.status === to) return { changed: false, from: latest.status, to };
    throw new IllegalOrderTransitionError(latest.status, to, orderId);
  }
  if (opts.message) {
    await db.orderEvent.create({ data: { orderId, type: opts.type ?? to, message: opts.message } });
  }
  // Cancellation has one entry point for every caller (returns, support, admin), so the email is queued here.
  if (to === "CANCELLED") {
    const o = await db.order.findUniqueOrThrow({ where: { id: orderId }, select: { email: true } });
    await queueOrderCancelled(db, { orderId, email: o.email });
  }
  return { changed: true, from, to };
}
