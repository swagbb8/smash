import type { Prisma, PrismaClient } from "@prisma/client";
import { sellableVariantWhere } from "../storefront/visibility";
import { queueSubscriptionNotice } from "../email/events";
import {
  SUBSCRIPTION_CONSENT_VERSION,
  consentText,
  nextRunAfter,
  subscriptionPriceCents,
  transition,
  validateConsent,
  type ConsentRecord,
  type SubStatus,
  type SubscriptionInterval,
} from "./logic";

export type SubscriptionResult = { ok: true; subscriptionId: string } | { ok: false; error: string };

export interface CreateSubscriptionInput {
  customerId: string;
  customerEmail: string;
  variantId: string;
  interval: number;
  /** The checkbox state. Only an explicit true counts as consent. */
  consentAccepted: boolean;
  /** True when created outside live Stripe mode. Test-mode due cycles get a PENDING order record. */
  testMode: boolean;
  now?: Date;
}

/**
 * Creates a subscription only with recorded consent. The consent wording and version are written
 * from the server's own constants, never taken from the browser. Creating a subscription never
 * charges a card.
 */
export async function createSubscription(db: PrismaClient, input: CreateSubscriptionInput): Promise<SubscriptionResult> {
  const now = input.now ?? new Date();
  const interval = input.interval as SubscriptionInterval;
  const consent: ConsentRecord | undefined = input.consentAccepted
    ? { customerEmail: input.customerEmail, acceptedAt: now, textVersion: SUBSCRIPTION_CONSENT_VERSION, interval }
    : undefined;
  const verdict = validateConsent(consent, input.interval);
  if (!verdict.ok) return { ok: false, error: verdict.reason };

  const variant = await db.variant.findFirst({
    where: { id: input.variantId, ...sellableVariantWhere() },
    select: { id: true, priceCents: true },
  });
  if (!variant) return { ok: false, error: "That option is no longer available" };

  const duplicate = await db.subscription.findFirst({
    where: { customerId: input.customerId, variantId: variant.id, status: { in: ["ACTIVE", "PAUSED"] } },
    select: { id: true },
  });
  if (duplicate) return { ok: false, error: "You already subscribe to this option. Manage it in your account." };

  const created = await db.subscription.create({
    data: {
      customerId: input.customerId,
      variantId: variant.id,
      interval,
      status: "ACTIVE",
      priceCents: subscriptionPriceCents(variant.priceCents),
      nextRunAt: nextRunAfter(now, interval),
      testMode: input.testMode,
      consentVersion: SUBSCRIPTION_CONSENT_VERSION,
      consentText: consentText(interval),
      consentAcceptedAt: now,
    },
    select: { id: true },
  });
  await queueSubscriptionNotice(db, { subscriptionId: created.id, email: input.customerEmail, event: "STARTED", at: now }).catch((e) => console.error("subscription email not queued:", (e as Error).message));
  return { ok: true, subscriptionId: created.id };
}

export type ChangeResult = { ok: true; status: SubStatus } | { ok: false; error: string };

/**
 * Pause, resume or cancel one of the customer's own subscriptions. Cancelling never signs the
 * customer out: this touches only the subscription row.
 */
export async function changeSubscription(
  db: PrismaClient,
  input: { customerId: string; subscriptionId: string; next: SubStatus; now?: Date },
): Promise<ChangeResult> {
  const now = input.now ?? new Date();
  const sub = await db.subscription.findFirst({ where: { id: input.subscriptionId, customerId: input.customerId } });
  if (!sub) return { ok: false, error: "Subscription not found" };
  const t = transition(sub.status as SubStatus, input.next);
  if (!t.ok) return { ok: false, error: t.reason };
  if (t.status === sub.status) return { ok: true, status: t.status };

  const data: Prisma.SubscriptionUpdateManyMutationInput = { status: t.status };
  if (t.status === "PAUSED") data.pausedAt = now;
  // Resuming starts a fresh cycle, so a resumed subscription is never charged straight away.
  if (t.status === "ACTIVE") {
    data.pausedAt = null;
    data.nextRunAt = nextRunAfter(now, sub.interval);
  }
  if (t.status === "CANCELLED") data.cancelledAt = now;

  // Conditional on the status just read, so two tabs clicking at once cannot both apply.
  const r = await db.subscription.updateMany({
    where: { id: sub.id, customerId: sub.customerId, status: sub.status },
    data,
  });
  if (r.count !== 1) return { ok: false, error: "This subscription changed in another window. Reload and try again." };
  const owner = await db.customer.findUnique({ where: { id: sub.customerId }, select: { email: true } });
  if (owner) {
    const event = t.status === "PAUSED" ? "PAUSED" : t.status === "CANCELLED" ? "CANCELLED" : "RESUMED";
    await queueSubscriptionNotice(db, { subscriptionId: sub.id, email: owner.email, event, at: now }).catch((e) => console.error("subscription email not queued:", (e as Error).message));
  }
  return { ok: true, status: t.status };
}

export async function listSubscriptions(db: PrismaClient, customerId: string) {
  return db.subscription.findMany({
    where: { customerId },
    orderBy: { createdAt: "desc" },
    take: 50,
    include: { variant: { select: { optionLabel: true, product: { select: { title: true, slug: true } } } } },
  });
}
