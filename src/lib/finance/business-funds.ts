import type { LedgerMode, PrismaClient } from "@prisma/client";
import { balances, cardSourceAccount } from "./ledger";
import { VERIFIED_MAX_AGE_MS } from "./bank";

/**
 * Funding priority for supplier purchases paid by card (Printful, Printify, Prodigi, CJ Auto Payment by card):
 *   1-2. Settled customer revenue through the Stripe card (Issuing balance, read from Stripe), when that is the card on file
 *   3.   Verified business bank funds (read-only bank balance, e.g. Mercury), when a business debit card is on file
 *   4.   The operating float the owner approved (Funded automatic), used as a rolling 7-day allowance
 *   5.   Otherwise wait for settlement (customers are told before paying)
 *   6.   Orders waiting longer than the owner's limit are raised to the owner (never refunded automatically)
 *
 * A balance counts only if it was read from its source in the last 30 minutes; charges booked since that read are
 * subtracted. An accounting estimate never authorizes spending. The sandbox supplier uses the TEST books as its
 * "bank", so tests never touch real money.
 */
export type FundingDecision = {
  ok: boolean; source: "verified-card-balance" | "verified-bank" | "approved-float" | "sandbox-books" | null;
  verifiedCents: number | null; floatCents: number; reserveCents: number; inFlightCents: number; heldCents: number; reason: string;
};
export type BusinessFunds = FundingDecision & { mode: LedgerMode; fundingMode: string; availableCents: number; bankCents: number; booksBankCents: number; sourceName: string | null; checkedAt: Date | null };

type Db = Pick<PrismaClient, "journalLine" | "journalEntry" | "supplierOrder" | "checkoutReservation" | "automationSettings" | "supplier" | "financeConnection">;

async function chargesSince(db: Db, account: string, since: Date) {
  const r = await db.journalLine.aggregate({ where: { account, entry: { mode: "LIVE", source: "supplier:charge", occurredAt: { gte: since } } }, _sum: { creditCents: true, debitCents: true } });
  return (r._sum.creditCents ?? 0) - (r._sum.debitCents ?? 0);
}

export async function businessFunds(db: Db, mode: LedgerMode, opts: { excludeSupplierOrderId?: string; costCents?: number; now?: Date } = {}): Promise<BusinessFunds> {
  const now = opts.now ?? new Date();
  const s = await db.automationSettings.findUnique({ where: { id: "singleton" } });
  const card = s?.supplierCardSource ?? "BUSINESS_DEBIT";
  const cardSuppliers = { fundingType: "CARD_AUTO_BILLING" as const, ...(mode === "TEST" ? { code: "mock" } : { code: { not: "mock" } }) };
  const inFlight = await db.supplierOrder.aggregate({ where: { status: "PENDING", supplier: cardSuppliers, ...(opts.excludeSupplierOrderId ? { id: { not: opts.excludeSupplierOrderId } } : {}) }, _sum: { costCents: true } });
  const cardIds = (await db.supplier.findMany({ where: cardSuppliers, select: { id: true } })).map((x) => x.id);
  const held = await db.checkoutReservation.aggregate({ where: { status: "ACTIVE", supplierId: { in: cardIds } }, _sum: { supplierCostCents: true, shippingCents: true } });
  const fundingMode = s?.fundingMode ?? "SELF_FUNDING";
  const reserveCents = s?.supplierReserveCents ?? 0;
  const inFlightCents = inFlight._sum.costCents ?? 0;
  const heldCents = (held._sum.supplierCostCents ?? 0) + (held._sum.shippingCents ?? 0);
  const booksBankCents = (await balances(db, mode)).bank;

  // Verified pool (sources 1-3).
  let verifiedCents: number | null = null;
  let source: FundingDecision["source"] = null;
  let sourceName: string | null = null;
  let checkedAt: Date | null = null;
  if (mode === "TEST") { verifiedCents = booksBankCents; source = "sandbox-books"; sourceName = "Sandbox books"; }
  else {
    const code = card === "ISSUING" ? "stripe-issuing" : card === "BUSINESS_DEBIT" ? "mercury" : null;
    const conn = code ? await db.financeConnection.findUnique({ where: { code } }) : null;
    if (conn?.checkedAt && conn.availableCents !== null && now.getTime() - conn.checkedAt.getTime() <= VERIFIED_MAX_AGE_MS) {
      verifiedCents = conn.availableCents - (await chargesSince(db, cardSourceAccount(card), conn.checkedAt));
      source = card === "ISSUING" ? "verified-card-balance" : "verified-bank";
      sourceName = card === "ISSUING" ? "Stripe card balance" : conn.accountName ?? "Business bank";
      checkedAt = conn.checkedAt;
    }
  }
  const verifiedAvail = verifiedCents === null ? null : verifiedCents - reserveCents - inFlightCents - heldCents;

  // Approved float (source 4): a rolling 7-day allowance of card charges.
  let floatCents = 0;
  if (fundingMode === "FUNDED_AUTOMATIC" && s?.fundedFloatApprovedAt && s.fundedFloatCents > 0) {
    const used = mode === "TEST"
      ? (await db.journalLine.aggregate({ where: { account: "bank", entry: { mode: "TEST", source: "supplier:charge", occurredAt: { gte: new Date(now.getTime() - 7 * 86_400_000) } } }, _sum: { creditCents: true } }))._sum.creditCents ?? 0
      : await chargesSince(db, cardSourceAccount(card), new Date(now.getTime() - 7 * 86_400_000));
    floatCents = Math.max(0, s.fundedFloatCents - used - inFlightCents);
  }

  const cost = opts.costCents ?? 0;
  const base = { verifiedCents: verifiedAvail, floatCents, reserveCents, inFlightCents, heldCents };
  let decision: FundingDecision;
  if (verifiedAvail !== null && verifiedAvail >= cost) decision = { ok: true, source, ...base, reason: `paid from ${sourceName}` };
  else if (floatCents >= cost && cost > 0) decision = { ok: true, source: "approved-float", ...base, reason: "paid from your approved operating float" };
  else decision = { ok: false, source: null, ...base, reason: verifiedAvail === null ? "business money could not be verified (connect the bank or the Stripe card), so the order waits" : "not enough business money yet, so the order waits for settled sales" };
  const availableCents = Math.max(verifiedAvail ?? 0, floatCents);
  return { ...decision, mode, fundingMode, availableCents, bankCents: verifiedCents ?? booksBankCents, booksBankCents, sourceName, checkedAt };
}

/** Earliest date pending Stripe payments become available, from Stripe's own availability dates in the books. */
export async function nextSettlementDate(db: Pick<PrismaClient, "journalEntry">, mode: LedgerMode, now = new Date()): Promise<Date | null> {
  const e = await db.journalEntry.findFirst({ where: { mode, source: "stripe:txn", availabilityPostedAt: null, availableOn: { gt: now } }, orderBy: { availableOn: "asc" }, select: { availableOn: true } });
  return e?.availableOn ?? null;
}

/**
 * Told to customers before they pay: when orders are currently waiting for funds, new orders ship later. Uses
 * Stripe's real availability dates when known; never promises a fixed number of days.
 */
export async function fulfillmentDelayNotice(db: Pick<PrismaClient, "orderEvent" | "automationSettings" | "journalEntry">, now = new Date()): Promise<string | null> {
  const s = await db.automationSettings.findUnique({ where: { id: "singleton" }, select: { fundingMode: true } });
  if (s?.fundingMode === "FUNDED_AUTOMATIC") return null;
  const waiting = await db.orderEvent.count({ where: { type: "SUPPLIER_HELD", message: { contains: "waiting for business money" }, createdAt: { gte: new Date(now.getTime() - 3 * 86_400_000) }, order: { status: "PAID" } } });
  if (!waiting) return null;
  const next = (await nextSettlementDate(db, "LIVE", now)) ?? (await nextSettlementDate(db, "TEST", now));
  return next
    ? `Busy right now: new orders ship after payments clear, expected from ${next.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" })}.`
    : "Busy right now: new orders may ship a few days later than usual while payments clear.";
}
