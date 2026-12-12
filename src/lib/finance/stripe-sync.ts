import type { LedgerMode, PrismaClient } from "@prisma/client";
import { balances, postEntry, type Account, type EntryInput, type Line } from "./ledger";
import { raiseAlert } from "../automation/alerts";

/**
 * Books Stripe balance transactions into the ledger from Stripe's own figures (amount, fee, net, status, reporting
 * category, availability date). Incremental and resumable: each page is booked then checkpointed, an interrupted run
 * continues from the last page, and re-reading a transaction is harmless (entries are unique per transaction id).
 *
 * - The Stripe side follows the transaction's status (pending or available), not the sign of the amount.
 * - A payment not yet matched to an order is held as "unmatched" (it may include sales tax) and corrected once matched.
 * - Refunds return the sales tax share of the order, so tax owed is not left overstated.
 * - Payouts and top-ups move money between Stripe and the bank: never revenue or expense.
 * - Anything else, other currencies, and refunds with no order go to the review queue; earnings stay unverified
 *   until it is empty.
 */
export type BalanceTxn = {
  id: string; amount: number; fee: number; net: number; currency: string; created: number; available_on: number;
  status: string; type: string; reporting_category: string; description?: string | null;
  source?: string | { id: string; object?: string; payment_intent?: string | { id: string } | null } | null;
};
export type StripeLedgerClient = {
  balanceTransactions: { list(params: Record<string, unknown>): Promise<{ data: BalanceTxn[]; has_more: boolean }> };
  balance: { retrieve(): Promise<{ available: { amount: number; currency: string }[]; pending: { amount: number; currency: string }[] }> };
};
type OrderRef = { id: string; taxCents: number; totalCents: number };

const CHARGE = new Set(["charge", "payment"]);
const REFUND = new Set(["refund", "refund_failure", "payment_refund"]);
const COUNTER: Record<string, Account> = {
  dispute: "disputes", dispute_reversal: "disputes",
  payout: "bank", payout_reversal: "bank", topup: "bank", topup_reversal: "bank",
  fee: "processing_fees", stripe_fee: "processing_fees", tax: "processing_fees",
};

export function paymentIntentOf(t: BalanceTxn): string | null {
  const src = t.source;
  if (!src || typeof src === "string") return null;
  const pi = src.payment_intent;
  return typeof pi === "string" ? pi : pi?.id ?? null;
}

/** Sales-tax share of an amount from the order's own totals, in whole cents (rounded half up). */
export function taxShare(amount: number, order: OrderRef) {
  if (order.totalCents <= 0 || order.taxCents <= 0) return 0;
  return Math.min(Math.floor((amount * order.taxCents + Math.floor(order.totalCents / 2)) / order.totalCents), order.taxCents, amount);
}

/**
 * Lines for one transaction. With a = amount, f = fee, n = a - f: the Stripe balance (pending or available, by status)
 * moves by n, the fee is an expense, and a goes to the account for its category. Debits minus credits = n + f - a = 0.
 * review is set when it could not be classified with confidence.
 */
export function linesForTxn(t: BalanceTxn, order: OrderRef | null): { lines: Line[]; counter: Account | "split"; review?: string } {
  const lines: Line[] = [];
  const side: Account = t.status === "available" ? "stripe_available" : "stripe_pending";
  if (t.net > 0) lines.push({ account: side, debit: t.net });
  else if (t.net < 0) lines.push({ account: side, credit: -t.net });
  if (t.fee > 0) lines.push({ account: "processing_fees", debit: t.fee });
  else if (t.fee < 0) lines.push({ account: "processing_fees", credit: -t.fee });
  const a = Math.abs(t.amount);
  const put = (account: Account, cents: number) => { if (cents) lines.push(t.amount > 0 ? { account, credit: cents } : { account, debit: cents }); };

  if (CHARGE.has(t.reporting_category)) {
    if (!order) { put("unmatched_receipts", a); return { lines, counter: "unmatched_receipts" }; }
    const tax = taxShare(a, order);
    put("sales_revenue", a - tax); put("sales_tax_payable", tax);
    return { lines, counter: "split" };
  }
  if (REFUND.has(t.reporting_category)) {
    if (!order) { put("suspense", a); return { lines, counter: "suspense", review: "refund with no matching order" }; }
    const tax = taxShare(a, order);
    put("refunds", a - tax); put("sales_tax_payable", tax);
    return { lines, counter: "split" };
  }
  const counter = COUNTER[t.reporting_category];
  if (counter) { put(counter, a); return { lines, counter }; }
  put("suspense", a);
  return { lines, counter: "suspense", review: `unrecognised Stripe category "${t.reporting_category}"` };
}

async function orderFor(db: PrismaClient, pi: string | null): Promise<OrderRef | null> {
  return pi ? db.order.findUnique({ where: { stripePaymentIntent: pi }, select: { id: true, taxCents: true, totalCents: true } }) : null;
}

async function review(db: PrismaClient, mode: LedgerMode, externalId: string, reason: string, amountCents: number, currency: string) {
  await db.ledgerReviewItem.upsert({ where: { mode_externalId: { mode, externalId } }, create: { mode, externalId, reason, amountCents, currency }, update: {} });
}

export async function syncStripeLedger(db: PrismaClient, stripe: StripeLedgerClient, mode: LedgerMode, opts: { now?: Date; maxPages?: number } = {}) {
  const now = opts.now ?? new Date();
  const key = `stripe:${mode}`;
  let state = await db.ledgerSyncState.upsert({ where: { key }, create: { key }, update: {} });
  const out = { booked: 0, duplicates: 0, review: 0, zero: 0, pages: 0, complete: false, availableBooked: 0, matched: 0, missingOrders: 0, reconciled: null as null | { pending: number; available: number } };
  const gte = Math.max(0, state.lastCreated - 3600); // small overlap; duplicates are skipped
  let after = state.resumeAfter ?? undefined;
  let high = state.pageHighCreated;
  for (let page = 0; page < (opts.maxPages ?? 20); page++) {
    const res = await stripe.balanceTransactions.list({ limit: 100, created: { gte }, expand: ["data.source"], ...(after ? { starting_after: after } : {}) });
    out.pages++;
    for (const t of res.data) {
      high = Math.max(high, t.created);
      if (t.amount === 0 && t.fee === 0) { out.zero++; continue; } // no money moved
      if (t.currency.toLowerCase() !== "usd") { await review(db, mode, t.id, `currency ${t.currency.toUpperCase()} is not supported`, t.amount, t.currency); out.review++; continue; }
      const pi = paymentIntentOf(t);
      const order = await orderFor(db, pi);
      const { lines, review: why } = linesForTxn(t, order);
      const entry: EntryInput = {
        mode, source: "stripe:txn", externalId: t.id, occurredAt: new Date(t.created * 1000), orderId: order?.id ?? null,
        externalRef: pi, category: t.reporting_category,
        availableOn: t.status !== "available" && t.net !== 0 ? new Date(t.available_on * 1000) : null,
        memo: `${t.reporting_category}: ${t.description ?? t.type}`, lines,
      };
      const r = await postEntry(db, entry);
      if (r.status === "posted") out.booked++; else out.duplicates++;
      if (why) { await review(db, mode, t.id, why, t.amount, t.currency); out.review++; }
    }
    after = res.data.at(-1)?.id ?? after;
    if (!res.has_more) {
      state = await db.ledgerSyncState.update({ where: { key }, data: { lastCreated: Math.max(state.lastCreated, high), resumeAfter: null, pageHighCreated: 0, syncedAt: now } });
      out.complete = true;
      break;
    }
    state = await db.ledgerSyncState.update({ where: { key }, data: { resumeAfter: after ?? null, pageHighCreated: high } });
  }

  out.matched = await matchLatePayments(db, mode, now);
  out.availableBooked = await bookAvailability(db, mode, now);

  // Paid orders older than a day with no booked charge are missing from the books.
  const dayAgo = new Date(now.getTime() - 86_400_000);
  const paidOrders = await db.order.findMany({ where: { stripePaymentIntent: { not: null }, status: { in: ["PAID", "SUBMITTED_TO_SUPPLIER", "PARTIALLY_SHIPPED", "SHIPPED", "DELIVERED", "PARTIALLY_REFUNDED", "REFUNDED"] }, createdAt: { lt: dayAgo } }, select: { id: true } });
  const booked = new Set((await db.journalEntry.findMany({ where: { mode, orderId: { in: paidOrders.map((o) => o.id) }, category: { in: [...CHARGE] } }, select: { orderId: true } })).map((e) => e.orderId));
  out.missingOrders = paidOrders.filter((o) => !booked.has(o.id)).length;
  const openReview = await db.ledgerReviewItem.count({ where: { mode, resolvedAt: null } });
  await db.ledgerSyncState.update({ where: { key }, data: { missingOrders: out.missingOrders, unmatched: openReview } });

  if (out.complete) out.reconciled = await reconcileStripe(db, stripe, mode, now);
  return out;
}

/**
 * Corrects entries booked before their order was known: an unmatched payment becomes revenue and sales tax, and a
 * refund held for review becomes a refund and returned tax. The original entry is never edited; a correction is added.
 */
export async function matchLatePayments(db: PrismaClient, mode: LedgerMode, now: Date) {
  const pending = await db.journalEntry.findMany({
    where: { mode, source: "stripe:txn", orderId: null, externalRef: { not: null }, category: { in: [...CHARGE, ...REFUND] } },
    include: { lines: true }, take: 200,
  });
  let n = 0;
  for (const e of pending) {
    const order = await orderFor(db, e.externalRef);
    if (!order) continue;
    const held = e.lines.find((l) => l.account === (CHARGE.has(e.category!) ? "unmatched_receipts" : "suspense"));
    if (!held) continue;
    const a = held.creditCents || held.debitCents;
    const tax = taxShare(a, order);
    const incoming = held.creditCents > 0; // a payment in (or a failed refund coming back)
    const lines: Line[] = CHARGE.has(e.category!)
      ? [{ account: "unmatched_receipts", debit: a }, { account: "sales_revenue", credit: a - tax }, { account: "sales_tax_payable", credit: tax }]
      : incoming
        ? [{ account: "suspense", debit: a }, { account: "refunds", credit: a - tax }, { account: "sales_tax_payable", credit: tax }]
        : [{ account: "refunds", debit: a - tax }, { account: "sales_tax_payable", debit: tax }, { account: "suspense", credit: a }];
    await db.$transaction(async (tx) => {
      await postEntry(tx, { mode, source: "stripe:match", externalId: e.externalId, occurredAt: now, orderId: order.id, category: e.category, memo: "matched to its order", lines });
      await tx.journalEntry.update({ where: { id: e.id }, data: { orderId: order.id } });
      await tx.ledgerReviewItem.updateMany({ where: { mode, externalId: e.externalId, resolvedAt: null }, data: { resolvedAt: now } });
    });
    n++;
  }
  return n;
}

/** Moves pending amounts to available once Stripe's availability date has passed (either direction). */
export async function bookAvailability(db: PrismaClient, mode: LedgerMode, now: Date) {
  const due = await db.journalEntry.findMany({
    where: { mode, source: "stripe:txn", availableOn: { lte: now }, availabilityPostedAt: null },
    include: { lines: { where: { account: "stripe_pending" } } }, take: 500,
  });
  let n = 0;
  for (const e of due) {
    const amount = e.lines.reduce((s, l) => s + l.debitCents - l.creditCents, 0);
    await db.$transaction(async (tx) => {
      if (amount !== 0) {
        const lines: Line[] = amount > 0
          ? [{ account: "stripe_available", debit: amount }, { account: "stripe_pending", credit: amount }]
          : [{ account: "stripe_pending", debit: -amount }, { account: "stripe_available", credit: -amount }];
        await postEntry(tx, { mode, source: "stripe:available", externalId: e.externalId, occurredAt: e.availableOn!, orderId: e.orderId, memo: "Stripe balance became available", lines });
      }
      await tx.journalEntry.update({ where: { id: e.id }, data: { availabilityPostedAt: now } });
    });
    if (amount !== 0) n++;
  }
  return n;
}

/** Compares the ledger's Stripe balances with Stripe's own and records any difference (alerting the owner). */
export async function reconcileStripe(db: PrismaClient, stripe: StripeLedgerClient, mode: LedgerMode, now = new Date()) {
  const actual = await stripe.balance.retrieve();
  const sum = (xs: { amount: number; currency: string }[]) => xs.filter((x) => x.currency.toLowerCase() === "usd").reduce((n, x) => n + x.amount, 0);
  const b = await balances(db, mode);
  const diff = { pending: sum(actual.pending) - b.stripe_pending, available: sum(actual.available) - b.stripe_available };
  await db.ledgerSyncState.update({ where: { key: `stripe:${mode}` }, data: { reconciledAt: now, diffPendingCents: diff.pending, diffAvailableCents: diff.available } });
  if (diff.pending !== 0 || diff.available !== 0) {
    await raiseAlert(db, {
      kind: "ledger_mismatch", dedupeKey: `ledger-mismatch:${mode}:${now.toISOString().slice(0, 10)}`, severity: "info",
      subject: `Stripe ${mode.toLowerCase()} balance differs from the books`,
      message: `Pending off by $${(diff.pending / 100).toFixed(2)}, available off by $${(diff.available / 100).toFixed(2)}. Automatic payouts stay off until they match; it is rechecked every sync.`,
    }, now);
  }
  return diff;
}
