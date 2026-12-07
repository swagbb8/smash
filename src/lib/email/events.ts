import type { Prisma, PrismaClient } from "@prisma/client";
import { enqueueEmail, enqueueSafely } from "./outbox";

/**
 * One helper per business event. Each is a single INSERT ... ON CONFLICT DO NOTHING keyed by the event's own
 * id, so calling it twice (webhook replay, job retry, manual re-run) queues one email. None renders or sends.
 * Pass an open transaction to make the email commit together with the state change; pass the root client
 * to enqueue after a commit. In a transaction a failed INSERT aborts the transaction like any other write.
 */
type Db = PrismaClient | Prisma.TransactionClient;

export const queueOrderConfirmation = (db: Db, o: { orderId: string; email: string }) =>
  enqueueEmail(db, { template: "order_confirmation", eventKey: o.orderId, to: o.email, payload: { orderId: o.orderId } });

/** Payment arrived for a checkout that had already expired: the order is held for review. */
export const queueLatePaymentNotice = (db: Db, o: { orderId: string; email: string }) =>
  enqueueEmail(db, { template: "payment_received", eventKey: `${o.orderId}:late`, to: o.email, payload: { orderId: o.orderId, late: true } });

export const queueShipped = (db: Db, o: { orderId: string; supplierOrderId: string; email: string }) =>
  enqueueEmail(db, { template: "order_shipped", eventKey: o.supplierOrderId, to: o.email, payload: { orderId: o.orderId, supplierOrderId: o.supplierOrderId } });

export const queueDelivered = (db: Db, o: { orderId: string; email: string }) =>
  enqueueEmail(db, { template: "order_delivered", eventKey: o.orderId, to: o.email, payload: { orderId: o.orderId } });

export const queueRefundIssued = (db: Db, o: { refundId: string; email: string }) =>
  enqueueEmail(db, { template: "refund_issued", eventKey: o.refundId, to: o.email, payload: { refundId: o.refundId } });

export const queueOrderCancelled = (db: Db, o: { orderId: string; email: string }) =>
  enqueueEmail(db, { template: "order_cancelled", eventKey: o.orderId, to: o.email, payload: { orderId: o.orderId } });

/** For the returns flow: `returnKey` is the id of the return request, so each return gets exactly one email. */
export const queueReturnInstructions = (db: Db, o: { orderId: string; returnKey: string; email: string; steps?: string[]; address?: string; deadline?: string }) =>
  enqueueEmail(db, { template: "return_instructions", eventKey: o.returnKey, to: o.email, payload: { orderId: o.orderId, steps: o.steps, address: o.address, deadline: o.deadline } });

export const queueSubscriptionNotice = (db: Db, o: { subscriptionId: string; email: string; event: "STARTED" | "PAUSED" | "RESUMED" | "CANCELLED"; at: Date }) =>
  enqueueEmail(db, { template: "subscription_notice", eventKey: `${o.subscriptionId}:${o.event}:${o.at.getTime()}`, to: o.email, payload: { subscriptionId: o.subscriptionId, event: o.event } });

export const queueWelcome = (db: Db, o: { customerId: string; email: string }) =>
  enqueueEmail(db, { template: "welcome", eventKey: o.customerId, to: o.email, payload: { customerId: o.customerId } });

/** Looks up the customer's email for events that only know an id. Returns null when there is no address. */
export async function customerEmail(db: Db, customerId: string): Promise<string | null> {
  return (await db.customer.findUnique({ where: { id: customerId }, select: { email: true } }))?.email ?? null;
}

export { enqueueSafely };
