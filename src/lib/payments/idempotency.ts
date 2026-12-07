import { createHash } from "node:crypto";
import type { PreparedCheckout } from "./checkout";

/** Window in which a repeated checkout of the same cart returns the same Stripe session. */
export const CHECKOUT_IDEMPOTENCY_WINDOW_MS = 2 * 60_000;

/**
 * Same visitor, same account, same priced lines, same coupon, inside the same short window: same key.
 * Anything that changes what would be charged (a line, a quantity, a price, the coupon) gives a new key.
 */
export function checkoutIdempotencyKey(
  input: { visitorId: string | null; customerId: string | null; prepared: PreparedCheckout },
  now = Date.now(),
): string {
  const p = input.prepared;
  const lines = p.lines.map((l) => `${l.variantId}x${l.quantity}@${l.unitPriceCents}`).sort().join(",");
  const raw = [input.visitorId ?? "-", input.customerId ?? "-", lines, p.couponCode ?? "-", p.discountCents, p.shippingCents, p.totalCents, Math.floor(now / CHECKOUT_IDEMPOTENCY_WINDOW_MS)].join("|");
  return createHash("sha256").update(raw).digest("hex").slice(0, 40);
}

/**
 * Stripe answers 409 (idempotency key in use) while an identical request is still in flight. The first request
 * finishes within moments, after which the same key returns its result, so wait briefly and ask again.
 */
export async function withIdempotencyRetry<T>(fn: () => Promise<T>, attempts = 5, waitMs = 400, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      const err = e as { statusCode?: number; type?: string; code?: string };
      const inFlight = err.statusCode === 409 && (err.code === "idempotency_key_in_use" || err.type === "StripeIdempotencyError" || err.type === "idempotency_error");
      if (!inFlight || i >= attempts) throw e;
      await sleep(waitMs * i);
    }
  }
}
