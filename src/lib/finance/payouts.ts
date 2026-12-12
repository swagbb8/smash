import type { LedgerMode, OwnerPayoutStatus, PayoutFrequency, PayoutSettings, PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { postEntry } from "./ledger";
import { raiseAlert } from "../automation/alerts";
import type { Earnings } from "./earnings";

/**
 * Owner payouts. Off until the owner authorizes them (with their admin password). Two ways money reaches the owner:
 *  - STRIPE_PAYOUT: only when the Stripe account's payout schedule is manual. SMASH creates one payout per period
 *    (Stripe idempotency key per period) to the bank already verified on the Stripe account. SMASH never changes
 *    bank details. It is booked as distributed only when Stripe reports the payout paid.
 *  - MANUAL_DISTRIBUTION: when Stripe pays out automatically, the owner moves the money and confirms it with one tap.
 */
export type PayoutAccount = { payouts_enabled?: boolean; settings?: { payouts?: { schedule?: { interval?: string } } } | null };
export type StripePayoutApi = {
  accounts: { retrieveCurrent(): Promise<PayoutAccount> };
  payouts: {
    create(p: { amount: number; currency: string; description: string; metadata: Record<string, string> }, o: { idempotencyKey: string }): Promise<{ id: string; status: string; arrival_date: number }>;
    retrieve(id: string): Promise<{ id: string; status: string; arrival_date: number; failure_message?: string | null }>;
  };
};

export async function getPayoutSettings(db: PrismaClient): Promise<PayoutSettings> {
  return db.payoutSettings.upsert({ where: { id: "singleton" }, create: { id: "singleton" }, update: {} });
}

export function periodKey(freq: PayoutFrequency, now: Date) {
  const d = now.toISOString().slice(0, 10);
  if (freq === "DAILY") return d;
  if (freq === "MONTHLY") return d.slice(0, 7);
  const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - ((now.getUTCDay() + 6) % 7)));
  return `w${monday.toISOString().slice(0, 10)}`;
}

const STATUS: Record<string, OwnerPayoutStatus> = { pending: "PENDING", in_transit: "IN_TRANSIT", paid: "PAID", failed: "FAILED", canceled: "CANCELED" };

export type PayoutPreview = { amountCents: number; period: string; via: "stripe" | "manual"; blockers: string[] };

export async function payoutPreview(db: PrismaClient, e: Earnings, s: PayoutSettings, account: PayoutAccount | null, now = new Date()): Promise<PayoutPreview> {
  const blockers: string[] = [];
  const period = periodKey(s.frequency, now);
  const manualSchedule = account?.settings?.payouts?.schedule?.interval === "manual";
  if (!e.verified) blockers.push(`Earnings not verified: ${e.reasons.join("; ")}`);
  if (e.eligibleCents <= 0) blockers.push("Nothing eligible to pay out right now");
  if (!account) blockers.push("Could not read the Stripe account");
  else if (account.payouts_enabled === false) blockers.push("Stripe has not enabled payouts on this account yet");
  if (account && !manualSchedule) blockers.push("Stripe pays out automatically on its own schedule. Move the eligible amount yourself and tap “I moved it”.");
  if (!s.enabled || !s.authorizedAt) blockers.push("Automatic payouts are off");
  if (await db.ownerPayout.findUnique({ where: { idempotencyKey: `owner-payout:${e.mode}:${period}` } })) blockers.push("Already paid out this period");
  return { amountCents: e.eligibleCents, period, via: manualSchedule ? "stripe" : "manual", blockers };
}

/** Creates this period's payout if nothing blocks it. One per period, whatever happens. */
export async function runScheduledPayout(db: PrismaClient, stripe: StripePayoutApi, e: Earnings, s: PayoutSettings, now = new Date()) {
  const account = await stripe.accounts.retrieveCurrent().catch(() => null);
  const p = await payoutPreview(db, e, s, account, now);
  if (p.blockers.length || p.via !== "stripe") return { created: false, blockers: p.blockers };
  const idempotencyKey = `owner-payout:${e.mode}:${p.period}`;
  let row;
  try {
    row = await db.ownerPayout.create({ data: { mode: e.mode, kind: "STRIPE_PAYOUT", amountCents: p.amountCents, idempotencyKey } });
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") return { created: false, blockers: ["Already paid out this period"] };
    throw err;
  }
  await createStripePayout(db, stripe, row.id, row.amountCents, idempotencyKey);
  return { created: true, amountCents: row.amountCents };
}

async function createStripePayout(db: PrismaClient, stripe: StripePayoutApi, rowId: string, amountCents: number, idempotencyKey: string) {
  try {
    const po = await stripe.payouts.create({ amount: amountCents, currency: "usd", description: "SMASH owner distribution", metadata: { smash_owner_payout: rowId } }, { idempotencyKey });
    await db.ownerPayout.update({ where: { id: rowId }, data: { stripePayoutId: po.id, status: STATUS[po.status] ?? "PENDING", arrivalDate: new Date(po.arrival_date * 1000), failureMessage: null } });
  } catch (err) {
    // The payout may or may not exist. The row stays REQUESTED and the same idempotency key is retried, which returns
    // the existing payout instead of making a second one.
    await db.ownerPayout.update({ where: { id: rowId }, data: { failureMessage: (err as Error).message.slice(0, 300) } });
  }
}

/** Follows payouts until Stripe says paid or failed; books the distribution only when paid. */
export async function refreshOwnerPayouts(db: PrismaClient, stripe: StripePayoutApi, now = new Date()) {
  const out = { retried: 0, paid: 0, failed: 0 };
  const stuck = await db.ownerPayout.findMany({ where: { kind: "STRIPE_PAYOUT", status: "REQUESTED", stripePayoutId: null, createdAt: { gt: new Date(now.getTime() - 23 * 3600_000) } } });
  for (const r of stuck) { await createStripePayout(db, stripe, r.id, r.amountCents, r.idempotencyKey); out.retried++; }
  const open = await db.ownerPayout.findMany({ where: { kind: "STRIPE_PAYOUT", stripePayoutId: { not: null }, status: { in: ["REQUESTED", "PENDING", "IN_TRANSIT"] } } });
  for (const r of open) {
    const po = await stripe.payouts.retrieve(r.stripePayoutId!).catch(() => null);
    if (!po) continue;
    const status = STATUS[po.status] ?? r.status;
    await db.ownerPayout.update({ where: { id: r.id }, data: { status, arrivalDate: new Date(po.arrival_date * 1000), failureMessage: po.failure_message ?? null } });
    if (status === "PAID") {
      await postEntry(db, { mode: r.mode, source: "owner:payout", externalId: po.id, occurredAt: new Date(po.arrival_date * 1000), memo: "Owner distribution (Stripe payout arrived)", lines: [{ account: "owner_distributions", debit: r.amountCents }, { account: "bank", credit: r.amountCents }] });
      out.paid++;
    } else if (status === "FAILED" || status === "CANCELED") {
      await raiseAlert(db, { kind: "owner_payout_failed", dedupeKey: `owner-payout:${r.id}`, severity: "needs_attention", subject: "An owner payout did not arrive", message: `Stripe says ${po.status}${po.failure_message ? `: ${po.failure_message}` : ""}. The money stays in Stripe. Check the bank on your Stripe account.` }, now);
      out.failed++;
    }
  }
  return out;
}

/** The owner moved money to themselves outside Stripe and confirmed it. Booked only on that confirmation. */
export async function recordManualDistribution(db: PrismaClient, mode: LedgerMode, amountCents: number, now = new Date()) {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new Error("amount must be positive whole cents");
  const key = `manual:${randomUUID()}`;
  const row = await db.ownerPayout.create({ data: { mode, kind: "MANUAL_DISTRIBUTION", amountCents, status: "PAID", idempotencyKey: key, arrivalDate: now } });
  await postEntry(db, { mode, source: "owner:distribution", externalId: row.id, occurredAt: now, memo: "Owner distribution (confirmed by owner)", lines: [{ account: "owner_distributions", debit: amountCents }, { account: "bank", credit: amountCents }] });
  return row;
}
