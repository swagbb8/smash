import type { LedgerMode, PrismaClient } from "@prisma/client";

/**
 * Double-entry ledger. Every entry balances (debits = credits, integer cents), and (mode, source, externalId) is unique,
 * so the same money event can never be booked twice. TEST and LIVE money never mix.
 */
type Normal = "debit" | "credit";
export const ACCOUNTS = {
  stripe_pending: { name: "Stripe pending balance", normal: "debit" },
  stripe_available: { name: "Stripe available balance", normal: "debit" },
  bank: { name: "Business bank", normal: "debit" },
  cj_wallet: { name: "CJ wallet", normal: "debit" },
  supplier_balances: { name: "Other supplier balances", normal: "debit" },
  suspense: { name: "Needs review", normal: "debit" },
  issuing_balance: { name: "Stripe card balance (Issuing)", normal: "debit" },
  sales_revenue: { name: "Sales revenue", normal: "credit" },
  refunds: { name: "Refunds to customers", normal: "debit" },
  sales_tax_payable: { name: "Sales tax payable", normal: "credit" },
  refund_liabilities: { name: "Refunds owed", normal: "credit" },
  unmatched_receipts: { name: "Customer payments not yet matched to an order", normal: "credit" },
  card_payable: { name: "Business credit card owed", normal: "credit" },
  cogs: { name: "Cost of goods sold", normal: "debit" },
  shipping_expense: { name: "Shipping", normal: "debit" },
  processing_fees: { name: "Payment processing fees", normal: "debit" },
  operating_expenses: { name: "Operating expenses", normal: "debit" },
  disputes: { name: "Disputes", normal: "debit" },
  owner_contributions: { name: "Owner contributions", normal: "credit" },
  owner_distributions: { name: "Owner distributions", normal: "debit" },
  owner_withdrawals: { name: "Owner withdrawals", normal: "debit" },
} as const satisfies Record<string, { name: string; normal: Normal }>;
export type Account = keyof typeof ACCOUNTS;

export type Line = { account: Account; debit?: number; credit?: number };
export type EntryInput = { mode: LedgerMode; source: string; externalId: string; occurredAt: Date; memo: string; orderId?: string | null; availableOn?: Date | null; externalRef?: string | null; category?: string | null; lines: Line[] };
export type PostResult = { status: "posted"; id: string } | { status: "duplicate" };

type Db = Pick<PrismaClient, "journalEntry">;

/** Throws unless the entry is well formed and balanced. */
export function validateEntry(e: EntryInput) {
  if (!e.externalId || !e.source) throw new Error("ledger: entry needs a source and an external id");
  const lines = e.lines.filter((l) => (l.debit ?? 0) !== 0 || (l.credit ?? 0) !== 0);
  if (lines.length < 2) throw new Error("ledger: an entry needs at least two lines");
  let dr = 0, cr = 0;
  for (const l of lines) {
    if (!(l.account in ACCOUNTS)) throw new Error(`ledger: unknown account ${l.account}`);
    const d = l.debit ?? 0, c = l.credit ?? 0;
    if (!Number.isSafeInteger(d) || !Number.isSafeInteger(c) || d < 0 || c < 0) throw new Error("ledger: amounts must be non-negative whole cents");
    if (d > 0 && c > 0) throw new Error("ledger: a line is either a debit or a credit");
    dr += d; cr += c;
  }
  if (dr !== cr) throw new Error(`ledger: entry ${e.source}/${e.externalId} does not balance (debits ${dr}, credits ${cr})`);
  return lines;
}

export async function postEntry(db: Db, e: EntryInput): Promise<PostResult> {
  const lines = validateEntry(e);
  // Checked first so this is safe inside a transaction (a unique violation would abort it); the catch covers races.
  if (await db.journalEntry.findUnique({ where: { mode_source_externalId: { mode: e.mode, source: e.source, externalId: e.externalId } }, select: { id: true } })) return { status: "duplicate" };
  try {
    const row = await db.journalEntry.create({
      data: {
        mode: e.mode, source: e.source, externalId: e.externalId, occurredAt: e.occurredAt, memo: e.memo.slice(0, 300),
        orderId: e.orderId ?? null, availableOn: e.availableOn ?? null, externalRef: e.externalRef ?? null, category: e.category ?? null,
        lines: { create: lines.map((l) => ({ account: l.account, debitCents: l.debit ?? 0, creditCents: l.credit ?? 0 })) },
      },
      select: { id: true },
    });
    return { status: "posted", id: row.id };
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") return { status: "duplicate" };
    throw err;
  }
}

/** Balance of each account in its normal direction (an asset's positive balance is money held). */
export async function balances(db: Pick<PrismaClient, "journalLine">, mode: LedgerMode, opts: { since?: Date } = {}): Promise<Record<Account, number>> {
  const rows = await db.journalLine.groupBy({
    by: ["account"],
    where: { entry: { mode, ...(opts.since ? { occurredAt: { gte: opts.since } } : {}) } },
    _sum: { debitCents: true, creditCents: true },
  });
  const out = Object.fromEntries(Object.keys(ACCOUNTS).map((k) => [k, 0])) as Record<Account, number>;
  for (const r of rows) {
    if (!(r.account in ACCOUNTS)) continue;
    const a = r.account as Account;
    const d = r._sum.debitCents ?? 0, c = r._sum.creditCents ?? 0;
    out[a] = ACCOUNTS[a].normal === "debit" ? d - c : c - d;
  }
  return out;
}

/** Profit from booked money only: revenue less refunds, disputes, goods, shipping, fees and running costs. */
export function reconciledProfit(b: Record<Account, number>) {
  return b.sales_revenue - b.refunds - b.disputes - b.cogs - b.shipping_expense - b.processing_fees - b.operating_expenses;
}

/** Supplier paid from its wallet: goods and freight become costs, the wallet goes down. */
export function supplierPaymentEntry(p: { mode: LedgerMode; supplierOrderId: string; supplierCode: string; orderId: string; costCents: number; shippingCents: number; paidAt: Date; paidFrom?: Account }): EntryInput {
  const freight = Math.min(Math.max(p.shippingCents, 0), p.costCents);
  return {
    mode: p.mode, source: "supplier:payment", externalId: p.supplierOrderId, occurredAt: p.paidAt, orderId: p.orderId,
    memo: `${p.supplierCode} supplier order paid`,
    lines: [
      { account: "cogs", debit: p.costCents - freight },
      { account: "shipping_expense", debit: freight },
      { account: p.paidFrom ?? (p.supplierCode === "cj" ? "cj_wallet" : "supplier_balances"), credit: p.costCents },
    ],
  };
}

/** Where a card-billed supplier's charge comes out of, from the owner's setting for the card on file. */
export function cardSourceAccount(source: string): Account {
  return source === "CREDIT_CARD" ? "card_payable" : source === "ISSUING" ? "issuing_balance" : "bank";
}

/** The owner added money to a supplier wallet, from the business bank or personally. */
export function walletTopUpEntry(p: { mode: LedgerMode; id: string; supplierCode: string; amountCents: number; from: "bank" | "owner"; at: Date }): EntryInput {
  return {
    mode: p.mode, source: "wallet:topup", externalId: p.id, occurredAt: p.at, memo: `${p.supplierCode} wallet top-up`,
    lines: [
      { account: p.supplierCode === "cj" ? "cj_wallet" : "supplier_balances", debit: p.amountCents },
      { account: p.from === "bank" ? "bank" : "owner_contributions", credit: p.amountCents },
    ],
  };
}
