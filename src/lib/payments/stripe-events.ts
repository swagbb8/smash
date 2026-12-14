import { recordStripeFee } from "../finance/profit";
import { raiseOwnerAlert } from "../email/owner-alerts";
import { convertReservations, holdForDelayedPayment, releaseReservations } from "./checkout-reservations";
import type { Prisma, PrismaClient } from "@prisma/client";
import type Stripe from "stripe";
import { markOrderPaid, expireOrder } from "./orders";
import { retryDelayMs } from "../automation/backoff";

/**
 * Stripe webhook processing. Every event is written to WebhookEvent once (unique source + messageId).
 * A claim (status PROCESSING with a lease) stops two deliveries from running at the same time.
 * Failed attempts are retried by the worker with exponential backoff, up to MAX_WEBHOOK_ATTEMPTS.
 * Every handler is idempotent, so a retry after a partial failure is safe.
 */
export const STRIPE_SOURCE = "stripe";
export const MAX_WEBHOOK_ATTEMPTS = 8;
export const WEBHOOK_LEASE_MS = 60_000;
export const WEBHOOK_RETRY_BASE_MS = 60_000;
export const WEBHOOK_RETRY_CAP_MS = 60 * 60_000;

export type StripeEventStatus = "PROCESSED" | "IGNORED" | "DUPLICATE" | "BUSY" | "FAILED";
export interface StripeEventResult { status: StripeEventStatus; detail?: string }

export interface StripeEventDeps {
  /** Submits a paid order to suppliers. Injected so tests never reach a real supplier. */
  fulfil: (orderId: string) => Promise<unknown>;
}

type Claim = { ok: true; attempts: number } | { ok: false; result: StripeEventResult };

/** Records and processes one verified event. Call once per delivery. */
export async function handleStripeEvent(db: PrismaClient, event: Stripe.Event, deps: StripeEventDeps, now = new Date()): Promise<StripeEventResult> {
  const claim = await claimEvent(db, event, now, "inbound");
  if (!claim.ok) return claim.result;
  return finish(db, event, claim.attempts, deps, now);
}

async function claimEvent(db: PrismaClient, event: Stripe.Event, now: Date, mode: "inbound" | "worker"): Promise<Claim> {
  const lease = new Date(now.getTime() + WEBHOOK_LEASE_MS);
  try {
    // First delivery: record the event and the audit line together.
    await db.$transaction([
      db.webhookEvent.create({
        data: {
          source: STRIPE_SOURCE,
          messageId: event.id,
          type: event.type,
          payload: event as unknown as Prisma.InputJsonValue,
          status: "PROCESSING",
          attempts: 1,
          lockedUntil: lease,
        },
      }),
      db.auditLog.create({ data: { actor: "stripe", action: event.type, detail: { id: event.id } } }),
    ]);
    return { ok: true, attempts: 1 };
  } catch (e) {
    if ((e as { code?: string }).code !== "P2002") throw e;
  }

  const existing = await db.webhookEvent.findUniqueOrThrow({ where: { source_messageId: { source: STRIPE_SOURCE, messageId: event.id } } });
  if (existing.status === "PROCESSED" || existing.status === "IGNORED") return { ok: false, result: { status: "DUPLICATE" } };

  const leaseExpired: Prisma.WebhookEventWhereInput = { status: "PROCESSING", lockedUntil: { lt: now } };
  const where: Prisma.WebhookEventWhereInput = mode === "inbound"
    // Stripe redelivering is itself a retry signal, so a FAILED row is claimable immediately.
    ? { source: STRIPE_SOURCE, messageId: event.id, OR: [{ status: "FAILED" }, { status: "RECEIVED" }, leaseExpired] }
    : {
        source: STRIPE_SOURCE,
        messageId: event.id,
        attempts: { lt: MAX_WEBHOOK_ATTEMPTS },
        OR: [{ status: "FAILED", OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] }, leaseExpired],
      };
  const res = await db.webhookEvent.updateMany({
    where,
    data: { status: "PROCESSING", attempts: { increment: 1 }, lockedUntil: lease, error: null },
  });
  if (res.count !== 1) return { ok: false, result: { status: "BUSY" } };
  return { ok: true, attempts: existing.attempts + 1 };
}

async function finish(db: PrismaClient, event: Stripe.Event, attempts: number, deps: StripeEventDeps, startedAt: Date): Promise<StripeEventResult> {
  const key = { source_messageId: { source: STRIPE_SOURCE, messageId: event.id } };
  let outcome: { status: "PROCESSED" | "IGNORED"; detail?: string };
  try {
    outcome = await apply(db, event, deps);
  } catch (e) {
    const msg = (e as Error).message.slice(0, 500);
    await db.webhookEvent.update({
      where: key,
      data: { status: "FAILED", error: msg, lockedUntil: null, nextAttemptAt: new Date(startedAt.getTime() + retryDelayMs(attempts, WEBHOOK_RETRY_BASE_MS, WEBHOOK_RETRY_CAP_MS)) },
    });
    return { status: "FAILED", detail: msg };
  }
  await db.webhookEvent.update({
    where: key,
    data: { status: outcome.status, error: outcome.detail ?? null, processedAt: new Date(), lockedUntil: null, nextAttemptAt: null },
  });
  return outcome;
}

async function apply(db: PrismaClient, event: Stripe.Event, deps: StripeEventDeps): Promise<{ status: "PROCESSED" | "IGNORED"; detail?: string }> {
  if (event.type === "checkout.session.async_payment_failed") {
    const session = event.data.object as Stripe.Checkout.Session;
    await releaseReservations(db, session.id, "delayed payment failed");
    const res = await expireOrder(db, session.id);
    return res.found ? { status: "PROCESSED", detail: "delayed payment failed" } : { status: "IGNORED", detail: "no order for this checkout session" };
  }
  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    const session = event.data.object as Stripe.Checkout.Session;
    if (session.payment_status !== "paid") {
      // A delayed payment method: keep the supplier funds held until it succeeds or fails.
      await holdForDelayedPayment(db, session.id);
      return { status: "IGNORED", detail: `payment_status ${session.payment_status}` };
    }
    const res = await markOrderPaid(db, session);
    if (!res) {
      // Money taken but no order: the supplier funds stay held and the owner is told.
      await raiseOwnerAlert(db, { kind: "order.failed", dedupeKey: `paid-no-order:${session.id}`, subject: "A payment came in with no order", message: `Stripe checkout ${session.id} was paid but SMASH has no order for it. Refund it in Stripe or create the order by hand.` });
      return { status: "IGNORED", detail: "no order for this checkout session" };
    }
    // Only now that the order carries the supplier obligation is the checkout hold converted.
    await convertReservations(db, session.id);
    if (res.changed) await emptyPurchasedCartLines(db, session, res.orderId);
    // Re-read so a retry after a failed fulfilment still submits; submission is idempotent per supplier.
    const order = await db.order.findUniqueOrThrow({ where: { id: res.orderId }, select: { status: true } });
    if (order.status === "PAID") await deps.fulfil(res.orderId);
    return { status: "PROCESSED" };
  }
  if (event.type === "checkout.session.expired") {
    const session = event.data.object as Stripe.Checkout.Session;
    // An expired session can no longer be paid, so its supplier funds are free again.
    await releaseReservations(db, session.id, "checkout session expired");
    const res = await expireOrder(db, session.id);
    if (!res.found) return { status: "IGNORED", detail: "no order for this checkout session" };
    return res.changed ? { status: "PROCESSED" } : { status: "IGNORED", detail: `order already ${res.status}` };
  }
  if (event.type === "issuing_authorization.request") {
    // Real-time approval for a Stripe card charge: approved only when it matches an order SMASH sent that supplier.
    const { handleIssuingAuthorizationRequest } = await import("../finance/issuing");
    const { getStripe } = await import("./stripe");
    const controls = await db.controlSettings.findUnique({ where: { id: "singleton" }, select: { liveCheckoutEnabled: true } });
    const d = await handleIssuingAuthorizationRequest(db, getStripe({ allowLive: !!controls?.liveCheckoutEnabled }) as never, event.data.object as never);
    return { status: "PROCESSED", detail: `${d.approve ? "approved" : "declined"}: ${d.reason}` };
  }
  if (event.type === "charge.dispute.created" || event.type === "charge.dispute.closed") {
    const { handleDispute } = await import("./disputes");
    return handleDispute(db, event.type, event.data.object as Stripe.Dispute);
  }
  if (event.type === "charge.succeeded") {
    // Replaces the estimated card fee with Stripe's actual fee, only when the event carries it.
    const charge = event.data.object as Stripe.Charge;
    const pi = typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id;
    if (!pi) return { status: "IGNORED", detail: "charge without payment intent" };
    await recordStripeFee(db, pi, charge.balance_transaction);
    return { status: "PROCESSED" };
  }
  return { status: "IGNORED", detail: `unhandled event type ${event.type}` };
}

/**
 * Removes the purchased lines from the buyer's cart, so a paid cart is not left full (and bought twice).
 * The cart id travels in the session metadata. Best effort: a failure here never fails the payment.
 */
async function emptyPurchasedCartLines(db: PrismaClient, session: Stripe.Checkout.Session, orderId: string) {
  const cartId = session.metadata?.cart;
  if (!cartId) return;
  try {
    const items = await db.orderItem.findMany({ where: { orderId }, select: { variantId: true } });
    await db.cartItem.deleteMany({ where: { cartId, variantId: { in: items.map((i) => i.variantId) } } });
  } catch {
    // The cart is a convenience; the order is already paid and recorded.
  }
}

/** Worker sweep: re-runs FAILED (or lease-expired) Stripe events whose retry time has come. */
export async function retryStripeEvents(db: PrismaClient, deps: StripeEventDeps, now = new Date()) {
  const due = await db.webhookEvent.findMany({
    where: {
      source: STRIPE_SOURCE,
      attempts: { lt: MAX_WEBHOOK_ATTEMPTS },
      OR: [
        { status: "FAILED", OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
        { status: "PROCESSING", lockedUntil: { lt: now } },
      ],
    },
    orderBy: { receivedAt: "asc" },
    take: 50,
  });
  const results: StripeEventResult[] = [];
  for (const row of due) {
    const event = row.payload as unknown as Stripe.Event;
    const claim = await claimEvent(db, event, now, "worker");
    if (!claim.ok) continue;
    results.push(await finish(db, event, claim.attempts, deps, now));
  }
  const exhausted = await db.webhookEvent.count({ where: { source: STRIPE_SOURCE, status: "FAILED", attempts: { gte: MAX_WEBHOOK_ATTEMPTS } } });
  return { attempted: results.length, processed: results.filter((r) => r.status === "PROCESSED" || r.status === "IGNORED").length, failed: results.filter((r) => r.status === "FAILED").length, exhausted };
}
