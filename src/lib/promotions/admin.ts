import type { PrismaClient } from "@prisma/client";
import { isUniqueViolation } from "../db-errors";
import type { CouponDraft } from "./validate";

export async function createCoupon(db: PrismaClient, draft: CouponDraft): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  try {
    const c = await db.coupon.create({
      data: {
        code: draft.code,
        type: draft.type,
        value: draft.value,
        expiresAt: draft.expiresAt,
        minSubtotalCents: draft.minSubtotalCents,
        active: true,
      },
      select: { id: true },
    });
    return { ok: true, id: c.id };
  } catch (e) {
    if (isUniqueViolation(e)) return { ok: false, error: "A coupon with this code already exists" };
    throw e;
  }
}

/** Enables or disables a coupon. Disabled coupons are refused at checkout and keep their redemption count. */
export async function setCouponActive(db: PrismaClient, id: string, active: boolean) {
  return db.coupon.update({ where: { id }, data: { active }, select: { id: true, code: true, active: true } });
}

export async function listCoupons(db: PrismaClient, take = 200) {
  return db.coupon.findMany({ orderBy: { createdAt: "desc" }, take });
}
