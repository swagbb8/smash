import type { PrismaClient } from "@prisma/client";

/**
 * Lifecycle of checkout funding reservations (made in automation/supplier-payments.ts before the Stripe session).
 * A reservation is released only when Stripe says the session can no longer be paid: the session expired, a delayed
 * payment failed, or the session was never delivered to the customer. A paid session converts it (the paid order then
 * carries the obligation).
 */
const BUFFER_MS = 10 * 60_000;
const DELAYED_PAYMENT_HOLD_MS = 7 * 86_400_000; // bank debits and similar can take several business days

/** Thirty-minute buckets keep one Stripe session per cart per bucket: double clicks reuse it, and identical parameters
 *  are sent for the same idempotency key. The session expires 30 to 60 minutes after it is created (Stripe's minimum is 30). */
export function checkoutWindow(now = new Date()) {
  const bucketMs = 30 * 60_000;
  const bucket = Math.floor(now.getTime() / bucketMs);
  const expiresAtUnix = Math.floor(((bucket + 1) * bucketMs + 30 * 60_000) / 1000);
  return { bucket, expiresAtUnix, holdUntil: new Date(expiresAtUnix * 1000 + BUFFER_MS) };
}

export async function bindReservations(db: PrismaClient, checkoutKey: string, sessionId: string, expiresAtUnix: number) {
  await db.checkoutReservation.updateMany({
    where: { checkoutKey, status: "ACTIVE" },
    data: { stripeSessionId: sessionId, expiresAt: new Date(expiresAtUnix * 1000 + BUFFER_MS) },
  });
}

export async function noteReservations(db: PrismaClient, checkoutKey: string, note: string) {
  await db.checkoutReservation.updateMany({ where: { checkoutKey, status: "ACTIVE" }, data: { note } });
}

export async function convertReservations(db: PrismaClient, sessionId: string, now = new Date()) {
  return (await db.checkoutReservation.updateMany({ where: { stripeSessionId: sessionId, status: "ACTIVE" }, data: { status: "CONVERTED", resolvedAt: now } })).count;
}

export async function releaseReservations(db: PrismaClient, sessionId: string, note: string, now = new Date()) {
  return (await db.checkoutReservation.updateMany({ where: { stripeSessionId: sessionId, status: "ACTIVE" }, data: { status: "RELEASED", resolvedAt: now, note } })).count;
}

/** The customer finished checkout with a payment that settles later: keep holding until it succeeds or fails. */
export async function holdForDelayedPayment(db: PrismaClient, sessionId: string, now = new Date()) {
  return (await db.checkoutReservation.updateMany({ where: { stripeSessionId: sessionId, status: "ACTIVE" }, data: { expiresAt: new Date(now.getTime() + DELAYED_PAYMENT_HOLD_MS), note: "waiting for a delayed payment" } })).count;
}

type Session = { id: string; status: string | null; payment_status: string; expires_at: number; metadata?: Record<string, string> | null };
type SessionReader = { checkout: { sessions: {
  retrieve(id: string): Promise<Session>;
  list(p: { created: { gte: number; lte: number }; limit: number }): Promise<{ data: Session[] }>;
} } };
const PAID_ORDER = ["PAID", "SUBMITTED_TO_SUPPLIER", "PARTIALLY_SHIPPED", "SHIPPED", "DELIVERED", "AWAITING_APPROVAL", "ON_HOLD"] as const;

/**
 * Sweeper for reservations past their hold time. Asks Stripe for the session's real status instead of assuming it
 * expired. Without Stripe access nothing is released (the money stays held).
 *  - No session id recorded (the app may have lost Stripe's response): look the session up by its checkout attempt id
 *    (metadata smash_checkout) among sessions created around that time. Released only if Stripe has none.
 *  - A paid session converts only when its order is recorded as paid; otherwise the hold stays and the owner is told.
 */
export async function sweepCheckoutReservations(db: PrismaClient, stripe: SessionReader | null, now = new Date()) {
  const due = await db.checkoutReservation.findMany({ where: { status: "ACTIVE", expiresAt: { lt: now } }, take: 100, orderBy: { expiresAt: "asc" } });
  const out = { released: 0, converted: 0, extended: 0, waiting: 0 };
  const seen = new Map<string, Awaited<ReturnType<SessionReader["checkout"]["sessions"]["retrieve"]>> | null>();
  for (const r of due) {
    if (!stripe) { out.waiting++; continue; }
    if (!r.stripeSessionId) {
      const t = Math.floor(r.createdAt.getTime() / 1000);
      const list = await stripe.checkout.sessions.list({ created: { gte: t - 300, lte: t + 3600 }, limit: 100 }).catch(() => null);
      if (!list) { out.waiting++; continue; }
      const found = list.data.find((x) => x.metadata?.smash_checkout === r.checkoutKey);
      if (!found) {
        await db.checkoutReservation.update({ where: { id: r.id }, data: { status: "RELEASED", resolvedAt: now, note: r.note ?? "Stripe has no checkout session for this attempt" } });
        out.released++;
        continue;
      }
      await db.checkoutReservation.updateMany({ where: { checkoutKey: r.checkoutKey, status: "ACTIVE" }, data: { stripeSessionId: found.id } });
      r.stripeSessionId = found.id;
      seen.set(found.id, found);
    }
    if (!seen.has(r.stripeSessionId)) seen.set(r.stripeSessionId, await stripe.checkout.sessions.retrieve(r.stripeSessionId).catch(() => null));
    const s = seen.get(r.stripeSessionId);
    if (!s) { out.waiting++; continue; }
    if (s.status === "expired") {
      await db.checkoutReservation.update({ where: { id: r.id }, data: { status: "RELEASED", resolvedAt: now, note: "checkout session expired" } });
      out.released++;
    } else if (s.status === "complete" && s.payment_status === "paid") {
      const order = await db.order.findUnique({ where: { stripeSessionId: r.stripeSessionId }, select: { status: true } });
      if (order && (PAID_ORDER as readonly string[]).includes(order.status)) {
        await db.checkoutReservation.update({ where: { id: r.id }, data: { status: "CONVERTED", resolvedAt: now } });
        out.converted++;
      } else {
        // Paid, but no paid order carries the supplier cost yet: keep holding (the webhook retry or the owner fixes the order).
        await db.checkoutReservation.update({ where: { id: r.id }, data: { expiresAt: new Date(now.getTime() + BUFFER_MS), note: "paid, waiting for the order to be recorded" } });
        out.extended++;
      }
    } else if (s.status === "complete") {
      await db.checkoutReservation.update({ where: { id: r.id }, data: { expiresAt: new Date(now.getTime() + DELAYED_PAYMENT_HOLD_MS), note: "waiting for a delayed payment" } });
      out.extended++;
    } else {
      // Still open: hold until Stripe's own expiry time.
      await db.checkoutReservation.update({ where: { id: r.id }, data: { expiresAt: new Date(Math.max(s.expires_at * 1000, now.getTime()) + BUFFER_MS) } });
      out.extended++;
    }
  }
  return out;
}
