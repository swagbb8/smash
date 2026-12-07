import type { PrismaClient } from "@prisma/client";
import { recordEstimatedProfit } from "../finance/profit";

export const CLAIM_TYPES = ["DAMAGED", "LOST", "WRONG_ITEM", "OTHER"] as const;
export type ClaimType = (typeof CLAIM_TYPES)[number];
export const CLAIM_STATUSES = ["OPEN", "SUBMITTED", "APPROVED", "REJECTED", "RECOVERED", "CLOSED"] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];
export const RECOVERY_CATEGORY = "SUPPLIER_CLAIM_RECOVERY";

/** Legal claim status moves. RECOVERED is reached only by recording the full amount, never set by hand. */
export const CLAIM_TRANSITIONS: Readonly<Record<ClaimStatus, readonly ClaimStatus[]>> = {
  OPEN: ["SUBMITTED", "CLOSED"],
  SUBMITTED: ["APPROVED", "REJECTED", "CLOSED"],
  APPROVED: ["CLOSED"],
  REJECTED: ["SUBMITTED", "CLOSED"],
  RECOVERED: ["CLOSED"],
  CLOSED: [],
};

export interface OpenClaimInput {
  supplierId: string;
  orderId?: string | null;
  returnId?: string | null;
  type: string;
  claimedCents: number;
  note?: string;
  externalRef?: string;
}

export async function openClaim(db: PrismaClient, i: OpenClaimInput): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  if (!(CLAIM_TYPES as readonly string[]).includes(i.type)) return { ok: false, error: "Choose a claim type" };
  if (!Number.isInteger(i.claimedCents) || i.claimedCents <= 0 || i.claimedCents > 100_000_000) return { ok: false, error: "Claimed amount must be more than $0" };
  const supplier = await db.supplier.findUnique({ where: { id: i.supplierId }, select: { id: true } });
  if (!supplier) return { ok: false, error: "Supplier not found" };
  if (i.orderId) {
    const so = await db.supplierOrder.findFirst({ where: { orderId: i.orderId, supplierId: i.supplierId, status: { notIn: ["FAILED", "CANCELLED"] } }, select: { costCents: true } });
    if (!so) return { ok: false, error: "That order has no supplier order with this supplier" };
    // A claim cannot be larger than what the supplier charged for the order, less claims already open on it.
    const others = await db.supplierClaim.aggregate({ _sum: { claimedCents: true }, where: { orderId: i.orderId, supplierId: i.supplierId, status: { notIn: ["REJECTED", "CLOSED"] } } });
    if (i.claimedCents + (others._sum.claimedCents ?? 0) > so.costCents) return { ok: false, error: "Claims on this order would exceed what the supplier charged for it" };
  }
  const row = await db.supplierClaim.create({
    data: { supplierId: i.supplierId, orderId: i.orderId ?? null, returnId: i.returnId ?? null, type: i.type, claimedCents: i.claimedCents, note: (i.note ?? "").slice(0, 1000), externalRef: i.externalRef?.slice(0, 100) || null },
  });
  if (i.orderId) await db.orderEvent.create({ data: { orderId: i.orderId, type: "CLAIM_OPENED", message: `supplier claim opened (${i.type.toLowerCase().replace("_", " ")}, ${i.claimedCents} cents)` } });
  return { ok: true, id: row.id };
}

export async function setClaimStatus(db: PrismaClient, id: string, to: ClaimStatus, note?: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const claim = await db.supplierClaim.findUnique({ where: { id }, select: { status: true } });
  if (!claim) return { ok: false, error: "Claim not found" };
  if (!CLAIM_TRANSITIONS[claim.status as ClaimStatus]?.includes(to)) return { ok: false, error: `A ${claim.status.toLowerCase()} claim cannot become ${to.toLowerCase()}` };
  const n = await db.supplierClaim.updateMany({
    where: { id, status: claim.status },
    data: { status: to, ...(note ? { note: note.slice(0, 1000) } : {}), ...(to === "REJECTED" || to === "CLOSED" ? { resolvedAt: new Date() } : {}) },
  });
  return n.count === 1 ? { ok: true } : { ok: false, error: "The claim changed; reload and try again" };
}

/**
 * Records money the supplier paid back. Rules (all enforced in the database, so concurrent calls are safe):
 *  - only an approved (or partly recovered) claim takes money; the total can never pass the claimed amount;
 *  - `reference` is unique, so the same payment recorded twice counts once;
 *  - the recovery lowers the order's actual cost (OrderProfit.recoveredCents) and is booked as a negative expense
 *    dated today, so the monthly P&L follows.
 */
export async function recordRecovery(db: PrismaClient, claimId: string, amountCents: number, reference?: string, now = new Date()): Promise<{ ok: true; recoveredCents: number; duplicate: boolean } | { ok: false; error: string }> {
  if (!Number.isInteger(amountCents) || amountCents <= 0) return { ok: false, error: "Amount must be more than $0" };
  const claim = await db.supplierClaim.findUnique({ where: { id: claimId } });
  if (!claim) return { ok: false, error: "Claim not found" };
  const ref = reference?.trim() || null;
  if (ref) {
    const dup = await db.supplierClaimRecovery.findUnique({ where: { reference: ref } });
    if (dup) return { ok: true, recoveredCents: claim.recoveredCents, duplicate: true };
  }
  if (claim.orderId) await recordEstimatedProfit(db, claim.orderId).catch(() => null); // makes sure the OrderProfit row exists
  try {
    return await db.$transaction(async (tx) => {
      const n = await tx.$executeRaw`
        UPDATE "SupplierClaim" SET "recoveredCents" = "recoveredCents" + ${amountCents}, "updatedAt" = ${now}
        WHERE id = ${claimId} AND status IN ('APPROVED', 'SUBMITTED') AND "recoveredCents" + ${amountCents} <= "claimedCents"`;
      if (n !== 1) throw new ClaimMoneyError("The claim is not approved, or this would recover more than was claimed");
      await tx.supplierClaimRecovery.create({ data: { claimId, amountCents, reference: ref } });
      if (claim.orderId) await tx.orderProfit.updateMany({ where: { orderId: claim.orderId }, data: { recoveredCents: { increment: amountCents } } });
      await tx.expense.create({
        data: { category: RECOVERY_CATEGORY, amountCents: -amountCents, date: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())), note: `Supplier claim recovery ${claimId}`.slice(0, 200), recurring: false },
      });
      const after = await tx.supplierClaim.findUniqueOrThrow({ where: { id: claimId } });
      if (after.recoveredCents >= after.claimedCents) await tx.supplierClaim.update({ where: { id: claimId }, data: { status: "RECOVERED", resolvedAt: now } });
      else if (after.status === "SUBMITTED") await tx.supplierClaim.update({ where: { id: claimId }, data: { status: "APPROVED" } });
      if (claim.orderId) await tx.orderEvent.create({ data: { orderId: claim.orderId, type: "CLAIM_RECOVERED", message: `supplier paid back ${amountCents} cents on a claim` } });
      return { ok: true as const, recoveredCents: after.recoveredCents, duplicate: false };
    });
  } catch (e) {
    if (e instanceof ClaimMoneyError) return { ok: false, error: e.message };
    if ((e as { code?: string }).code === "P2002") return { ok: true, recoveredCents: claim.recoveredCents, duplicate: true };
    throw e;
  }
}

class ClaimMoneyError extends Error {}

export async function claimTotals(db: PrismaClient) {
  const rows = await db.supplierClaim.groupBy({ by: ["status"], _sum: { claimedCents: true, recoveredCents: true }, _count: true });
  return rows.map((r) => ({ status: r.status, count: r._count, claimedCents: r._sum.claimedCents ?? 0, recoveredCents: r._sum.recoveredCents ?? 0 }));
}
