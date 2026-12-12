import type { LedgerMode, PrismaClient } from "@prisma/client";
import { balances, postEntry, type Account, type EntryInput, type Line } from "./ledger";
import { raiseAlert } from "../automation/alerts";

/**
 * Books Stripe balance transactions into the ledger from Stripe's own figures (amount, fee, net, reporting category,
 * availability date). Incremental and resumable: each page is booked then checkpointed, an interrupted run continues
 * from the last page, and re-reading a transaction is harmless because entries are unique per transaction id.
 *
 * A payout moves money from Stripe to the bank: it is never revenue or expense.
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

const COUNTER: Record<string, Account> = {
  charge: "sales_revenue", payment: "sales_revenue",
  refund: "refunds", refund_failure: "refunds", payment_refund: "refunds",
  dispute: "disputes", dispute_reversal: "disputes",
  payout: "bank", payout_reversal: "bank",
  fee: "processing_fees", stripe_fee: "processing_fees", tax: "processing_fees",
};

function paymentIntentOf(t: BalanceTxn): string | null {
  const src = t.source;
  if (!src || typeof src === "string") return null;
  const pi = src.payment_intent;
  return typeof pi === "string" ? pi : pi?.id ?? null;
}

/**
 * Lines for one transaction. With a = amount, f = fee, n = a - f: the Stripe balance moves by n (pending when money
 * comes in, available when it goes out), the fee is an expense, and the amount goes to the account for its category.
 * Debits minus credits = n + f - a = 0 for every sign.
 */
export function linesForTxn(t: BalanceTxn, taxCents = 0): { lines: Line[]; counter: Account } {
  const counter = COUNTER[t.reporting_category] ?? COUNTER[t.type] ?? "suspense";
  const lines: Line[] = [];
  if (t.net > 0) lines.push({ account: "stripe_pending", debit: t.net });
  else if (t.net < 0) lines.push({ account: "stripe_available", credit: -t.net });
  if (t.fee > 0) lines.push({ account: "processing_fees", debit: t.fee });
  else if (t.fee < 0) lines.push({ account: "processing_fees", credit: -t.fee });
  if (counter === "sales_revenue" && t.amount > 0) {
    const tax = Math.min(Math.max(taxCents, 0), t.amount);
    lines.push({ account: "sales_revenue", credit: t.amount - tax });
    if (tax) lines.push({ account: "sales_tax_payable", credit: tax });
  } else if (t.amount > 0) lines.push({ account: counter, credit: t.amount });
  else if (t.amount < 0) lines.push({ account: counter, debit: -t.amount });
  return { lines, counter };
}

export async function syncStripeLedger(db: PrismaClient, stripe: StripeLedgerClient, mode: LedgerMode, opts: { now?: Date; maxPages?: number } = {}) {
  const now = opts.now ?? new Date();
  const key = `stripe:${mode}`;
  let state = await db.ledgerSyncState.upsert({ where: { key }, create: { key }, update: {} });
  const out = { booked: 0, duplicates: 0, suspense: 0, pages: 0, complete: false, availableBooked: 0, missingOrders: 0 as number, reconciled: null as null | { pending: number; available: number } };
  const gte = Math.max(0, state.lastCreated - 3600); // small overlap; duplicates are skipped
  let after = state.resumeAfter ?? undefined;
  let high = state.pageHighCreated;
  for (let page = 0; page < (opts.maxPages ?? 20); page++) {
    const res = await stripe.balanceTransactions.list({ limit: 100, created: { gte }, expand: ["data.source"], ...(after ? { starting_after: after } : {}) });
    out.pages++;
    for (const t of res.data) {
      high = Math.max(high, t.created);
      if (t.currency.toLowerCase() !== "usd") { out.suspense++; continue; }
      const pi = paymentIntentOf(t);
      const order = pi ? await db.order.findUnique({ where: { stripePaymentIntent: pi }, select: { id: true, taxCents: true } }) : null;
      const { lines, counter } = linesForTxn(t, order?.taxCents ?? 0);
      if (counter === "suspense") out.suspense++;
      const entry: EntryInput = {
        mode, source: "stripe:txn", externalId: t.id, occurredAt: new Date(t.created * 1000), orderId: order?.id ?? null,
        availableOn: t.net > 0 ? new Date(t.available_on * 1000) : null,
        memo: `${t.reporting_category}: ${t.description ?? t.type}`, lines,
      };
      const r = await postEntry(db, entry);
      if (r.status === "posted") out.booked++; else out.duplicates++;
    }
    after = res.data.at(-1)?.id ?? after;
    if (!res.has_more) {
      state = await db.ledgerSyncState.update({ where: { key }, data: { lastCreated: Math.max(state.lastCreated, high), resumeAfter: null, pageHighCreated: 0, syncedAt: now, unmatched: await db.journalEntry.count({ where: { mode, lines: { some: { account: "suspense" } } } }) } });
      out.complete = true;
      break;
    }
    state = await db.ledgerSyncState.update({ where: { key }, data: { resumeAfter: after ?? null, pageHighCreated: high } });
  }

  out.availableBooked = await bookAvailability(db, mode, now);

  // Paid orders older than a day with no booked charge: a missing record.
  out.missingOrders = await db.order.count({
    where: { stripePaymentIntent: { not: null }, status: { in: ["PAID", "SUBMITTED_TO_SUPPLIER", "PARTIALLY_SHIPPED", "SHIPPED", "DELIVERED"] }, createdAt: { lt: new Date(now.getTime() - 86_400_000) } },
  }) - await db.journalEntry.count({ where: { mode, source: "stripe:txn", orderId: { not: null }, occurredAt: { lt: new Date(now.getTime() - 86_400_000) }, lines: { some: { account: "sales_revenue" } } } });
  out.missingOrders = Math.max(0, out.missingOrders);

  if (out.complete) out.reconciled = await reconcileStripe(db, stripe, mode, now);
  return out;
}

/** Moves pending amounts to available once Stripe's availability date has passed. */
export async function bookAvailability(db: PrismaClient, mode: LedgerMode, now: Date) {
  const due = await db.journalEntry.findMany({
    where: { mode, source: "stripe:txn", availableOn: { lte: now }, availabilityPostedAt: null },
    include: { lines: { where: { account: "stripe_pending" } } }, take: 500,
  });
  let n = 0;
  for (const e of due) {
    const amount = e.lines.reduce((s, l) => s + l.debitCents - l.creditCents, 0);
    if (amount > 0) {
      await postEntry(db, { mode, source: "stripe:available", externalId: e.externalId, occurredAt: e.availableOn!, orderId: e.orderId, memo: "Stripe funds became available", lines: [{ account: "stripe_available", debit: amount }, { account: "stripe_pending", credit: amount }] });
      n++;
    }
    await db.journalEntry.update({ where: { id: e.id }, data: { availabilityPostedAt: now } });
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
      message: `Pending off by $${(diff.pending / 100).toFixed(2)}, available off by $${(diff.available / 100).toFixed(2)}. Usually timing (funds becoming available); it is rechecked every sync.`,
    }, now);
  }
  return diff;
}
