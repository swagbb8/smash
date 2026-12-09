import type { PrismaClient, Prisma } from "@prisma/client";
import { applyCoupon, normaliseCode, type Coupon } from "./coupons";
import { CustomerFacingError } from "../errors";

export async function loadCoupon(db: PrismaClient, rawCode: string): Promise<Coupon | null> {
  const row = await db.coupon.findUnique({ where: { code: normaliseCode(rawCode) } });
  if (!row) return null;
  return {
    code: row.code,
    type: row.type as Coupon["type"],
    value: row.value,
    minSubtotalCents: row.minSubtotalCents ?? undefined,
    startsAt: row.startsAt ?? undefined,
    expiresAt: row.expiresAt ?? undefined,
    maxRedemptions: row.maxRedemptions ?? undefined,
    redemptions: row.redemptions,
    active: row.active,
    firstOrderOnly: row.firstOrderOnly,
    categoryIds: row.categoryIds.length ? row.categoryIds : undefined,
    profitGuard: row.profitGuard,
  };
}

/** Validates a code against a priced cart. Throws a customer-facing message when it does not apply. */
export async function quoteCoupon(
  db: PrismaClient,
  rawCode: string,
  cart: { subtotalCents: number; lines: { categoryId?: string; lineCents: number }[]; isFirstOrder: boolean; isGuest?: boolean },
): Promise<{ code: string; discountCents: number; profitGuard: boolean }> {
  const coupon = await loadCoupon(db, rawCode);
  const r = applyCoupon(coupon, cart);
  if (!r.ok) throw new CustomerFacingError(r.reason);
  return { code: coupon!.code, discountCents: r.discountCents, profitGuard: coupon!.profitGuard === true };
}

/**
 * Counts a redemption once, when the order is paid. The conditional update stops two
 * concurrent payments from taking the last use of a limited code.
 */
export async function redeemCoupon(db: PrismaClient | Prisma.TransactionClient, code: string): Promise<boolean> {
  // One guarded statement: the limit check and the increment happen atomically in the database.
  const n = await db.$executeRaw`
    UPDATE "Coupon" SET redemptions = redemptions + 1
    WHERE code = ${code} AND active = true
      AND ("maxRedemptions" IS NULL OR redemptions < "maxRedemptions")`;
  return n === 1;
}
