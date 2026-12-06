// Subscribe-and-save logic. Pure functions; nothing here charges a customer.
// Activation requires: explicit customer consent record, owner authorisation of subscriptions, and live Stripe.

export const SUBSCRIPTION_INTERVALS_DAYS = [30, 60, 90] as const;
export type SubscriptionInterval = (typeof SUBSCRIPTION_INTERVALS_DAYS)[number];

export interface ConsentRecord {
  customerEmail: string;
  acceptedAt: Date;
  textVersion: string;        // version of the consent wording the customer saw
  interval: SubscriptionInterval;
  ipHash?: string;
}

/** The exact consent wording shown at checkout. Bump the version when the wording changes. */
export const SUBSCRIPTION_CONSENT_VERSION = "2026-12-v1";
export const SUBSCRIPTION_CONSENT_TEXT =
  "I agree to an automatic recurring order every {interval} days at the subscription price, charged to my saved card. " +
  "I can pause, change or cancel at any time from my account or the link in each reminder email, and cancellation takes effect before the next charge.";

export function consentText(interval: SubscriptionInterval): string {
  return SUBSCRIPTION_CONSENT_TEXT.replace("{interval}", String(interval));
}

export function validateConsent(c: ConsentRecord | undefined, interval: number): { ok: true } | { ok: false; reason: string } {
  if (!c) return { ok: false, reason: "Subscription consent was not recorded" };
  if (c.textVersion !== SUBSCRIPTION_CONSENT_VERSION) return { ok: false, reason: "Consent was given to an outdated version of the terms" };
  if (c.interval !== interval) return { ok: false, reason: "Consent does not match the selected interval" };
  if (!(SUBSCRIPTION_INTERVALS_DAYS as readonly number[]).includes(interval)) return { ok: false, reason: "Unsupported interval" };
  return { ok: true };
}

export function nextRunAfter(from: Date, intervalDays: number): Date {
  return new Date(from.getTime() + intervalDays * 86400_000);
}

export type SubStatus = "ACTIVE" | "PAUSED" | "CANCELLED";

/** Transitions allowed for a subscription. Cancelling is always permitted and is final. */
export function transition(current: SubStatus, next: SubStatus): { ok: true; status: SubStatus } | { ok: false; reason: string } {
  if (current === next) return { ok: true, status: next };
  if (current === "CANCELLED") return { ok: false, reason: "A cancelled subscription cannot be reactivated; start a new one" };
  if (next === "CANCELLED") return { ok: true, status: next };
  if (current === "ACTIVE" && next === "PAUSED") return { ok: true, status: next };
  if (current === "PAUSED" && next === "ACTIVE") return { ok: true, status: next };
  return { ok: false, reason: "Invalid transition" };
}

/** Discount for subscribers. Owner-configurable; default 10% off. */
export function subscriptionPriceCents(regularCents: number, discountPercent = 10): number {
  return Math.round(regularCents * (1 - discountPercent / 100));
}

/** Whether a scheduled charge should run now: active, due, and not past its cancellation/pause state. */
export function isDueForCharge(s: { status: SubStatus; nextRunAt: Date }, now = new Date()): boolean {
  return s.status === "ACTIVE" && s.nextRunAt.getTime() <= now.getTime();
}
