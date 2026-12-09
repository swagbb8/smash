// Coupon validation and discount math. Pure functions. Persistence is added in the database layer.

export interface Coupon {
  code: string;                      // stored uppercase
  type: "PERCENT" | "FIXED";
  value: number;                     // percent (0-100) or cents
  minSubtotalCents?: number;
  startsAt?: Date;
  expiresAt?: Date;
  maxRedemptions?: number;
  redemptions?: number;
  active: boolean;
  firstOrderOnly?: boolean;
  categoryIds?: string[];            // if set, discount applies only to these categories
  profitGuard?: boolean;             // cap the discount so every item keeps the minimum profit (checked at checkout)
}

export interface CartForCoupon {
  subtotalCents: number;
  lines: { categoryId?: string; lineCents: number }[];
  isFirstOrder: boolean;
  /** A guest has no order history we can check, so first-order codes need a signed-in account. */
  isGuest?: boolean;
}

export type CouponResult =
  | { ok: true; discountCents: number }
  | { ok: false; reason: string };

export function normaliseCode(code: string): string {
  return code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 32);
}

export function applyCoupon(c: Coupon | null, cart: CartForCoupon, now = new Date()): CouponResult {
  if (!c) return { ok: false, reason: "Code not recognised" };
  if (!c.active) return { ok: false, reason: "Code is not active" };
  if (c.startsAt && now < c.startsAt) return { ok: false, reason: "Code is not valid yet" };
  if (c.expiresAt && now > c.expiresAt) return { ok: false, reason: "Code has expired" };
  if (c.maxRedemptions !== undefined && (c.redemptions ?? 0) >= c.maxRedemptions) return { ok: false, reason: "Code has been fully redeemed" };
  if (c.firstOrderOnly && cart.isGuest) return { ok: false, reason: "Sign in to use this first-order code" };
  if (c.firstOrderOnly && !cart.isFirstOrder) return { ok: false, reason: "Code is for first orders only" };
  if (c.minSubtotalCents && cart.subtotalCents < c.minSubtotalCents) {
    return { ok: false, reason: `Spend at least $${(c.minSubtotalCents / 100).toFixed(2)} to use this code` };
  }
  const eligibleBase = c.categoryIds?.length
    ? cart.lines.filter((l) => l.categoryId && c.categoryIds!.includes(l.categoryId)).reduce((s, l) => s + l.lineCents, 0)
    : cart.subtotalCents;
  if (eligibleBase <= 0) return { ok: false, reason: "Code does not apply to items in your cart" };

  let discount = c.type === "PERCENT" ? Math.floor((eligibleBase * c.value) / 100) : Math.min(c.value, eligibleBase);
  discount = Math.min(discount, cart.subtotalCents); // never more than the cart
  return { ok: true, discountCents: Math.max(0, discount) };
}
