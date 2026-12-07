import type { PrismaClient } from "@prisma/client";
import type { SupplierAdapter } from "../supplier/types";
import { CANCELLABLE_STATUSES, IllegalOrderTransitionError, transitionOrder } from "../payments/order-state";
import { issueRefund, RefundError, type RefundGateway } from "../payments/refunds";
import { getSupportPolicy } from "../support/policy";
import { STALE_PENDING_MS } from "../automation/fulfillment";

export interface CancellationDeps {
  adapters: Map<string, SupplierAdapter>;
  mode: "test" | "live" | "none";
  gateway: () => RefundGateway;
  now?: Date;
}

export const OPEN_CANCELLATION = ["REQUESTED", "PROCESSING", "NEEDS_ATTENTION"];

/** Creates (or returns the open) cancellation request for an order that has not shipped. */
export async function createCancellationRequest(
  db: PrismaClient,
  orderId: string,
  input: { source: "CUSTOMER" | "OWNER" | "SUPPLIER"; reason?: string },
): Promise<{ ok: true; id: string; existing: boolean } | { ok: false; error: string }> {
  const order = await db.order.findUnique({ where: { id: orderId }, select: { status: true, supplierOrders: { select: { status: true } } } });
  if (!order) return { ok: false, error: "Order not found." };
  const cancellable = (CANCELLABLE_STATUSES as readonly string[]).includes(order.status);
  if (!cancellable || order.supplierOrders.some((s) => s.status === "SHIPPED")) {
    return { ok: false, error: "This order has already shipped or can no longer be cancelled. If it arrives and you do not want it, request a return instead." };
  }
  const open = await db.cancellationRequest.findFirst({ where: { orderId, status: { in: OPEN_CANCELLATION } }, select: { id: true } });
  if (open) return { ok: true, id: open.id, existing: true };
  const row = await db.cancellationRequest.create({ data: { orderId, source: input.source, reason: (input.reason ?? "").slice(0, 500) } });
  await db.orderEvent.create({ data: { orderId, type: "CANCEL_REQUESTED", message: `cancellation requested (${input.source.toLowerCase()})` } });
  return { ok: true, id: row.id, existing: false };
}

export interface CancellationResult { status: "COMPLETED" | "NEEDS_ATTENTION" | "DENIED" | "SKIPPED"; note?: string }

/**
 * Carries out one cancellation request.
 *  1. Claim the request (one worker only).
 *  2. Stop every supplier order. A supplier that supports cancellation is cancelled by API. One that does not
 *     (or errors) is flagged for the owner and NOTHING else happens until the owner confirms: we never refund a
 *     customer for goods a supplier may still ship without the owner knowing.
 *  3. Move the order to CANCELLED through the state machine.
 *  4. Refund what is left. If the refund cannot complete the request stays NEEDS_ATTENTION and is resumed later.
 * `supplierConfirmed` is the owner saying the supplier side is handled (cancelled by hand, or accepted as a loss).
 */
export async function processCancellation(db: PrismaClient, requestId: string, deps: CancellationDeps, opts: { supplierConfirmed?: boolean } = {}): Promise<CancellationResult> {
  const claimed = await db.cancellationRequest.updateMany({
    where: { id: requestId, status: { in: ["REQUESTED", "NEEDS_ATTENTION"] } },
    data: { status: "PROCESSING" },
  });
  if (claimed.count !== 1) return { status: "SKIPPED", note: "already processed or in progress" };
  const now = deps.now ?? new Date();
  const finish = async (status: "COMPLETED" | "NEEDS_ATTENTION" | "DENIED", note: string, extra: { supplierOutcome?: string; refundId?: string } = {}): Promise<CancellationResult> => {
    await db.cancellationRequest.update({
      where: { id: requestId },
      data: { status, note, ...extra, resolvedAt: status === "NEEDS_ATTENTION" ? null : new Date() },
    });
    return { status, note };
  };
  try {
    const req = await db.cancellationRequest.findUniqueOrThrow({ where: { id: requestId } });
    const order = await db.order.findUniqueOrThrow({ where: { id: req.orderId }, include: { supplierOrders: { include: { supplier: true } } } });
    const alreadyCancelled = order.status === "CANCELLED";
    if (!alreadyCancelled) {
      if (!(CANCELLABLE_STATUSES as readonly string[]).includes(order.status) || order.supplierOrders.some((s) => s.status === "SHIPPED")) {
        await db.orderEvent.create({ data: { orderId: order.id, type: "CANCEL_DENIED", message: "cancellation refused: the order has already shipped" } });
        return await finish("DENIED", "order already shipped; a return is the next step");
      }
      // Step 2: supplier orders.
      let supplierOutcome = "NONE";
      let blocked = false;
      for (const so of order.supplierOrders) {
        if (so.status === "CANCELLED") { supplierOutcome = supplierOutcome === "NONE" ? "CANCELLED" : supplierOutcome; continue; }
        const inFlight = so.status === "PENDING" && now.getTime() - so.updatedAt.getTime() < STALE_PENDING_MS;
        if (!so.externalOrderId && !inFlight) {
          // Never placed with the supplier (failed or stale attempt): just stop retries.
          await db.supplierOrder.update({ where: { id: so.id }, data: { status: "CANCELLED", flaggedAt: null, nextAttemptAt: null } });
          continue;
        }
        if (opts.supplierConfirmed) {
          await db.supplierOrder.update({ where: { id: so.id }, data: { status: "CANCELLED", flaggedAt: null, nextAttemptAt: null } });
          supplierOutcome = "CONFIRMED_BY_OWNER";
          continue;
        }
        const adapter = deps.adapters.get(so.supplier.code);
        try {
          if (!adapter || inFlight) throw new Error(inFlight ? "supplier submission is in progress" : "supplier adapter is not active");
          await adapter.cancelOrder(so.externalOrderId!);
          await db.supplierOrder.update({ where: { id: so.id }, data: { status: "CANCELLED", flaggedAt: null, nextAttemptAt: null } });
          await db.orderEvent.create({ data: { orderId: order.id, type: "SUPPLIER_CANCELLED", message: `${so.supplier.code} order ${so.externalOrderId} cancelled by API` } });
          supplierOutcome = supplierOutcome === "UNSUPPORTED" ? "UNSUPPORTED" : "CANCELLED";
        } catch (e) {
          blocked = true;
          supplierOutcome = "UNSUPPORTED";
          const msg = (e as Error).message.slice(0, 300);
          await db.supplierOrder.update({ where: { id: so.id }, data: { flaggedAt: now, lastError: `cancel failed: ${msg}` } });
          await db.orderEvent.create({ data: { orderId: order.id, type: "ATTENTION", message: `customer cancellation: ${so.supplier.code} order ${so.externalOrderId ?? "(pending)"} could not be cancelled by API (${msg}). Cancel it in the supplier dashboard, then confirm here.` } });
        }
      }
      if (blocked) return await finish("NEEDS_ATTENTION", "supplier order could not be cancelled automatically; cancel it with the supplier, then confirm", { supplierOutcome });
      // Step 3: order status.
      try {
        await transitionOrder(db, order.id, "CANCELLED", { type: "CANCELLED", message: `order cancelled before shipment (${req.source.toLowerCase()} request)` });
      } catch (e) {
        if (e instanceof IllegalOrderTransitionError) return await finish("DENIED", "order moved to a state that cannot be cancelled while this was processed");
        throw e;
      }
      await db.cancellationRequest.update({ where: { id: requestId }, data: { supplierOutcome } });
    }
    // Step 4: refund the remainder.
    const fresh = await db.order.findUniqueOrThrow({ where: { id: order.id }, select: { totalCents: true, refundedCents: true, stripePaymentIntent: true } });
    const remaining = fresh.totalCents - fresh.refundedCents;
    const pending = await db.refund.count({ where: { orderId: order.id, status: "PENDING" } });
    if (pending > 0) return await finish("NEEDS_ATTENTION", "a refund for this order is still being confirmed with Stripe");
    if (remaining <= 0 || !fresh.stripePaymentIntent) {
      return await finish("COMPLETED", remaining > 0 ? "cancelled; no Stripe payment on file, so nothing was refunded automatically" : "cancelled; nothing left to refund");
    }
    try {
      const r = await issueRefund(db, { orderId: order.id, amountCents: remaining, reason: "order cancelled before shipment", mode: deps.mode, gateway: deps.gateway, source: "CANCELLATION", sourceId: requestId });
      return await finish("COMPLETED", `cancelled and refunded ${remaining} cents`, { refundId: r.refundId });
    } catch (e) {
      if (e instanceof RefundError) return await finish("NEEDS_ATTENTION", `cancelled, but the refund did not complete: ${e.message}`.slice(0, 400));
      throw e;
    }
  } catch (e) {
    await db.cancellationRequest.update({ where: { id: requestId }, data: { status: "NEEDS_ATTENTION", note: `error: ${(e as Error).message.slice(0, 300)}` } });
    return { status: "NEEDS_ATTENTION", note: (e as Error).message };
  }
}

/** Owner denies a request that has not been carried out. */
export async function denyCancellation(db: PrismaClient, requestId: string, reason: string): Promise<boolean> {
  const n = await db.cancellationRequest.updateMany({ where: { id: requestId, status: { in: ["REQUESTED", "NEEDS_ATTENTION"] } }, data: { status: "DENIED", note: reason.slice(0, 500), resolvedAt: new Date() } });
  return n.count === 1;
}

/**
 * Worker sweep: frees requests stuck in PROCESSING (crash), and carries out REQUESTED ones when the owner policy
 * auto-cancels. NEEDS_ATTENTION requests that only waited on a Stripe confirmation are retried too.
 */
export async function sweepCancellations(db: PrismaClient, deps: CancellationDeps) {
  const now = deps.now ?? new Date();
  const policy = await getSupportPolicy(db);
  await db.cancellationRequest.updateMany({ where: { status: "PROCESSING", updatedAt: { lt: new Date(now.getTime() - 10 * 60_000) } }, data: { status: "NEEDS_ATTENTION", note: "processing was interrupted; retrying" } });
  const out: CancellationResult[] = [];
  const due = await db.cancellationRequest.findMany({
    where: { OR: [{ status: "REQUESTED" }, { status: "NEEDS_ATTENTION", note: { contains: "still being confirmed" } }, { status: "NEEDS_ATTENTION", note: { contains: "refund did not complete" } }] },
    orderBy: { createdAt: "asc" },
    take: 25,
  });
  for (const r of due) {
    if (r.status === "REQUESTED") {
      const auto = r.source === "SUPPLIER" ? (await getSupportPolicy(db)).autoRefundOnSupplierCancel : policy.autoCancelBeforeShipment;
      if (!auto) continue;
    }
    out.push(await processCancellation(db, r.id, deps));
  }
  return out;
}
