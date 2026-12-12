import type { LedgerMode, OwnerPayout, OwnerPayoutStatus, PayoutFrequency, PayoutSettings, PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { postEntry } from "./ledger";
import { raiseAlert } from "../automation/alerts";
import type { Earnings } from "./earnings";

/**
 * Owner payouts, in two strictly separate parts:
 *  - reconcileOwnerPayouts: read-only. Follows payouts Stripe already has, finds one whose creation response was lost
 *    (by its metadata), repairs missing books, records reversals. Runs even when payouts are off or paused. It never
 *    creates a payout and never retries a create.
 *  - executeOwnerPayout: the only path that creates one. It re-checks, at that moment: authorization, emergency pause,
 *    mode, Stripe account, payout destination, manual payout schedule, no unresolved payout of any period, the
 *    minimum interval, the maximum amount, and freshly computed verified earnings. The reservation (the OwnerPayout
 *    row) is made under a lock; the Stripe call is made once, with an idempotency key.
 *
 * Where the money lands matters: if the bank on the Stripe account is the business bank, a payout is a transfer
 * (Stripe sync books it to "bank") and nothing is paid to the owner until the owner confirms moving it. Only when the
 * owner says that bank is personal is an arrived payout booked as a distribution. SMASH never changes bank details.
 */
export type PayoutAccount = {
  id?: string; payouts_enabled?: boolean;
  settings?: { payouts?: { schedule?: { interval?: string } } } | null;
  external_accounts?: { data?: { id: string; currency?: string; default_for_currency?: boolean; last4?: string }[] } | null;
};
type StripePayout = { id: string; status: string; arrival_date: number; destination?: string | { id: string } | null; failure_message?: string | null; metadata?: Record<string, string> | null };
export type StripePayoutApi = {
  accounts: { retrieveCurrent(): Promise<PayoutAccount> };
  payouts: {
    create(p: { amount: number; currency: string; description: string; metadata: Record<string, string> }, o: { idempotencyKey: string }): Promise<StripePayout>;
    retrieve(id: string): Promise<StripePayout>;
    list(p: { created: { gte: number }; limit: number }): Promise<{ data: StripePayout[] }>;
  };
};

const PAYOUT_LOCK_KEY = 73_422_104;
const STATUS: Record<string, OwnerPayoutStatus> = { pending: "PENDING", in_transit: "IN_TRANSIT", paid: "PAID", failed: "FAILED", canceled: "CANCELED" };
const UNRESOLVED: OwnerPayoutStatus[] = ["REQUESTED", "PENDING", "IN_TRANSIT"];
const MIN_INTERVAL_MS: Record<PayoutFrequency, number> = { DAILY: 20 * 3600_000, WEEKLY: 6 * 86_400_000, MONTHLY: 27 * 86_400_000 };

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

/** The account's default USD bank, when Stripe shows it. */
export function defaultDestination(a: PayoutAccount | null): string | null {
  const banks = a?.external_accounts?.data ?? [];
  return (banks.find((b) => b.default_for_currency && (!b.currency || b.currency === "usd")) ?? null)?.id ?? null;
}
const destOf = (p: StripePayout) => (typeof p.destination === "string" ? p.destination : p.destination?.id) ?? null;

export type PayoutPreview = { amountCents: number; period: string; via: "stripe" | "manual"; blockers: string[] };

/** Everything that must be true before a new payout may be created. Read-only. */
export async function payoutPreview(db: PrismaClient, e: Earnings, s: PayoutSettings, account: PayoutAccount | null, now = new Date(), ctx: { emergencyShutdown?: boolean } = {}): Promise<PayoutPreview> {
  const blockers: string[] = [];
  const period = periodKey(s.frequency, now);
  const manualSchedule = account?.settings?.payouts?.schedule?.interval === "manual";
  if (ctx.emergencyShutdown) blockers.push("Emergency pause is on");
  if (!e.verified) blockers.push(`Earnings not verified: ${e.reasons.join("; ")}`);
  if (e.eligibleCents <= 0) blockers.push("Nothing eligible to pay out right now");
  if (e.eligibleCents > s.maxPayoutCents) blockers.push("Amount is over your largest payout");
  if (!account) blockers.push("Could not read the Stripe account");
  else {
    if (account.payouts_enabled === false) blockers.push("Stripe has not enabled payouts on this account yet");
    if (!manualSchedule) blockers.push("Stripe pays out automatically on its own schedule. Move the eligible amount yourself and tap “I moved it”.");
    if (s.authorizedAccountId && account.id && account.id !== s.authorizedAccountId) blockers.push("The Stripe account changed since you authorized payouts. Authorize again.");
    const dest = defaultDestination(account);
    if (s.authorizedDestination && dest && dest !== s.authorizedDestination) blockers.push("The bank on your Stripe account changed since you authorized payouts. Authorize again.");
  }
  if (!s.enabled || !s.authorizedAt) blockers.push("Automatic payouts are off");
  if (s.authorizedMode && s.authorizedMode !== e.mode) blockers.push(`Authorized for ${s.authorizedMode.toLowerCase()} mode, store is in ${e.mode.toLowerCase()} mode`);
  const open = await db.ownerPayout.count({ where: { kind: "STRIPE_PAYOUT", status: { in: UNRESOLVED } } });
  if (open) blockers.push("An earlier payout is not finished yet");
  const recent = await db.ownerPayout.findFirst({ where: { kind: "STRIPE_PAYOUT", status: { notIn: ["FAILED", "CANCELED"] }, createdAt: { gt: new Date(now.getTime() - MIN_INTERVAL_MS[s.frequency]) } } });
  if (recent) blockers.push("Already paid out this period");
  return { amountCents: e.eligibleCents, period, via: manualSchedule ? "stripe" : "manual", blockers };
}

/**
 * The only code that creates a payout. Earnings are computed here, fresh, not passed in. Nothing is retried: if the
 * call's outcome is unknown the row stays REQUESTED and only the read-only reconciliation resolves it.
 */
export async function executeOwnerPayout(db: PrismaClient, stripe: StripePayoutApi, ctx: { mode: LedgerMode; emergencyShutdown: boolean; earnings: () => Promise<Earnings>; now?: Date }) {
  const now = ctx.now ?? new Date();
  const s = await getPayoutSettings(db);
  if (!s.enabled || !s.authorizedAt || ctx.emergencyShutdown) return { created: false, blockers: [ctx.emergencyShutdown ? "Emergency pause is on" : "Automatic payouts are off"] };
  const account = await stripe.accounts.retrieveCurrent().catch(() => null);
  const e = await ctx.earnings();
  if (e.mode !== ctx.mode) return { created: false, blockers: ["Mode changed while working out earnings"] };
  const p = await payoutPreview(db, e, s, account, now, ctx);
  if (p.blockers.length || p.via !== "stripe") return { created: false, blockers: p.blockers };

  const idempotencyKey = `owner-payout:${e.mode}:${p.period}`;
  const row = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${PAYOUT_LOCK_KEY})`;
    const fresh = await tx.payoutSettings.findUnique({ where: { id: "singleton" } });
    if (!fresh?.enabled || !fresh.authorizedAt) return null;
    if (await tx.ownerPayout.count({ where: { kind: "STRIPE_PAYOUT", OR: [{ status: { in: UNRESOLVED } }, { idempotencyKey }, { status: { notIn: ["FAILED", "CANCELED"] }, createdAt: { gt: new Date(now.getTime() - MIN_INTERVAL_MS[fresh.frequency]) } }] } })) return null;
    return tx.ownerPayout.create({ data: { mode: e.mode, kind: "STRIPE_PAYOUT", amountCents: p.amountCents, idempotencyKey, destinationKind: fresh.stripePayoutGoesTo } });
  });
  if (!row) return { created: false, blockers: ["Another payout is already in progress"] };
  try {
    const po = await stripe.payouts.create({ amount: row.amountCents, currency: "usd", description: "SMASH owner payout", metadata: { smash_owner_payout: row.id } }, { idempotencyKey });
    await applyPayoutStatus(db, row, po, s, now);
  } catch (err) {
    await db.ownerPayout.update({ where: { id: row.id }, data: { failureMessage: `outcome unknown: ${(err as Error).message.slice(0, 250)}` } });
  }
  return { created: true, amountCents: row.amountCents };
}

/**
 * Records Stripe's status and everything it means for the books in one transaction: an arrived payout to a personal
 * bank is a distribution; a payout to the business bank is only a transfer (booked by the Stripe sync). A payout that
 * fails after arriving gets a reversal entry; the original entry is kept.
 */
async function applyPayoutStatus(db: PrismaClient, row: OwnerPayout, po: StripePayout, s: PayoutSettings, now: Date) {
  const status = STATUS[po.status] ?? row.status;
  await db.$transaction(async (tx) => {
    await tx.ownerPayout.update({ where: { id: row.id }, data: { stripePayoutId: po.id, status, arrivalDate: new Date(po.arrival_date * 1000), failureMessage: po.failure_message ?? null } });
    const personal = row.destinationKind === "PERSONAL";
    if (status === "PAID" && !row.ledgerPostedAt) {
      if (personal) await postEntry(tx, { mode: row.mode, source: "owner:payout", externalId: po.id, occurredAt: new Date(po.arrival_date * 1000), memo: "Owner distribution (Stripe payout to personal bank arrived)", lines: [{ account: "owner_distributions", debit: row.amountCents }, { account: "bank", credit: row.amountCents }] });
      await tx.ownerPayout.update({ where: { id: row.id }, data: { ledgerPostedAt: now } });
    }
    if ((status === "FAILED" || status === "CANCELED") && row.ledgerPostedAt && !row.reversedAt) {
      if (personal) await postEntry(tx, { mode: row.mode, source: "owner:payout-reversal", externalId: po.id, occurredAt: now, memo: "Payout returned by the bank", lines: [{ account: "bank", debit: row.amountCents }, { account: "owner_distributions", credit: row.amountCents }] });
      await tx.ownerPayout.update({ where: { id: row.id }, data: { reversedAt: now } });
    }
  });
  // Pin the destination the first time Stripe shows it, so a later bank change is noticed.
  const dest = destOf(po);
  if (dest && !s.authorizedDestination) await db.payoutSettings.update({ where: { id: "singleton" }, data: { authorizedDestination: dest } });
  if (status === "FAILED" || status === "CANCELED") {
    await raiseAlert(db, { kind: "owner_payout_failed", dedupeKey: `owner-payout:${row.id}:${status}`, severity: "needs_attention", subject: "An owner payout did not arrive", message: `Stripe says ${po.status}${po.failure_message ? `: ${po.failure_message}` : ""}. The money goes back to Stripe. Check the bank on your Stripe account.` }, now);
  }
}

/** Read-only: never creates or retries a payout. Safe to run when payouts are off or paused. */
export async function reconcileOwnerPayouts(db: PrismaClient, stripe: StripePayoutApi, now = new Date()) {
  const out = { found: 0, updated: 0, notCreated: 0 };
  const s = await getPayoutSettings(db);
  // A create call whose response was lost: look it up by the metadata SMASH put on it.
  const lost = await db.ownerPayout.findMany({ where: { kind: "STRIPE_PAYOUT", status: "REQUESTED", stripePayoutId: null } });
  for (const r of lost) {
    const list = await stripe.payouts.list({ created: { gte: Math.floor(r.createdAt.getTime() / 1000) - 300 }, limit: 100 }).catch(() => null);
    if (!list) continue;
    const po = list.data.find((x) => x.metadata?.smash_owner_payout === r.id);
    if (po) { await applyPayoutStatus(db, r, po, s, now); out.found++; continue; }
    if (now.getTime() - r.createdAt.getTime() > 24 * 3600_000) {
      await db.ownerPayout.update({ where: { id: r.id }, data: { status: "FAILED", failureMessage: "Stripe has no payout for this request" } });
      out.notCreated++;
    }
  }
  // Known payouts: follow open ones, recently paid ones (a paid payout can still be returned), and paid ones whose
  // books were never written (repair).
  const known = await db.ownerPayout.findMany({ where: { kind: "STRIPE_PAYOUT", stripePayoutId: { not: null }, OR: [{ status: { in: UNRESOLVED } }, { status: "PAID", ledgerPostedAt: null }, { status: "PAID", updatedAt: { gt: new Date(now.getTime() - 14 * 86_400_000) } }] } });
  for (const r of known) {
    const po = await stripe.payouts.retrieve(r.stripePayoutId!).catch(() => null);
    if (!po) continue;
    if (STATUS[po.status] !== r.status || (r.status === "PAID" && !r.ledgerPostedAt)) { await applyPayoutStatus(db, r, po, s, now); out.updated++; }
  }
  return out;
}

export type DrawKind = "distribution" | "withdrawal";

/** The owner moved money from the business to themselves and confirmed it. Booked only on that confirmation. */
export async function recordManualDistribution(db: PrismaClient, mode: LedgerMode, amountCents: number, now = new Date(), kind: DrawKind = "distribution") {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new Error("amount must be positive whole cents");
  const row = await db.ownerPayout.create({ data: { mode, kind: "MANUAL_DISTRIBUTION", amountCents, status: "PAID", idempotencyKey: `manual:${randomUUID()}`, arrivalDate: now, destinationKind: "PERSONAL", ledgerPostedAt: now } });
  await postEntry(db, { mode, source: "owner:distribution", externalId: row.id, occurredAt: now, memo: kind === "withdrawal" ? "Owner withdrawal (confirmed by owner)" : "Owner distribution (confirmed by owner)", lines: [{ account: kind === "withdrawal" ? "owner_withdrawals" : "owner_distributions", debit: amountCents }, { account: "bank", credit: amountCents }] });
  return row;
}

/** What the owner authorizes: this mode, this Stripe account and (when Stripe shows it) this bank. */
export async function authorizationSnapshot(stripe: StripePayoutApi, mode: LedgerMode) {
  const account = await stripe.accounts.retrieveCurrent();
  return { authorizedMode: mode, authorizedAccountId: account.id ?? null, authorizedDestination: defaultDestination(account) };
}
