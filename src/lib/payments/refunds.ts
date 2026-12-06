import type { PrismaClient } from "@prisma/client";

/** Refund amounts are whole cents above zero. NaN, fractions and negatives are refused. */
export function refundAmountProblem(amountCents: number): string | null {
  return Number.isSafeInteger(amountCents) && amountCents > 0 ? null : "invalid refund amount";
}

/**
 * Reserves refund cents on the order in one conditional UPDATE, before Stripe is called. Two concurrent
 * refunds cannot both pass the check. Returns null when the amount would exceed what was paid.
 */
export async function reserveRefund(db: PrismaClient, orderId: string, amountCents: number) {
  const rows = await db.$queryRaw<{ refundedCents: number; totalCents: number }[]>`
    UPDATE "Order" SET "refundedCents" = "refundedCents" + ${amountCents}
    WHERE id = ${orderId}
      AND "stripePaymentIntent" IS NOT NULL
      AND "refundedCents" + ${amountCents} <= "totalCents"
    RETURNING "refundedCents", "totalCents"`;
  return rows[0] ?? null;
}

/** Gives back a reservation when Stripe rejects the refund. */
export async function releaseRefund(db: PrismaClient, orderId: string, amountCents: number): Promise<void> {
  await db.$executeRaw`UPDATE "Order" SET "refundedCents" = "refundedCents" - ${amountCents} WHERE id = ${orderId}`;
}
