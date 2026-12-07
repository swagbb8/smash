import { normaliseCode } from "./coupons";

export interface CouponDraft {
  code: string;                       // normalised, uppercase
  type: "PERCENT" | "FIXED";
  value: number;                      // whole percent (1-100) or cents
  expiresAt: Date | null;             // end of the chosen UTC day
  minSubtotalCents: number | null;
}

export type CouponDraftResult = { ok: true; value: CouponDraft } | { ok: false; error: string };

const MAX_FIXED_CENTS = 1_000_000; // $10,000

/**
 * Pure. Checks an owner's coupon form. Values are in the units the owner typed: whole percent for
 * PERCENT, dollars for FIXED (converted to cents here). The code must already be in normal form,
 * so a code that would be silently altered by normaliseCode is refused instead.
 */
export function validateCouponDraft(
  input: { code: unknown; type: unknown; value: unknown; expiresOn?: unknown; minSpend?: unknown },
  now = new Date(),
): CouponDraftResult {
  const raw = String(input.code ?? "").trim().toUpperCase();
  const code = normaliseCode(raw);
  if (code.length < 3 || code !== raw) return { ok: false, error: "Code must be 3 to 32 letters or numbers (underscores and hyphens allowed)" };

  const type = String(input.type ?? "");
  if (type !== "PERCENT" && type !== "FIXED") return { ok: false, error: "Type must be a percentage or a fixed amount" };

  const n = Number(String(input.value ?? "").trim());
  if (!Number.isFinite(n) || n <= 0) return { ok: false, error: "Value must be greater than zero" };
  let value: number;
  if (type === "PERCENT") {
    if (!Number.isInteger(n) || n > 100) return { ok: false, error: "A percentage must be a whole number from 1 to 100" };
    value = n;
  } else {
    if (Math.round(n * 100) / 100 !== n) return { ok: false, error: "A fixed amount can have at most two decimal places" };
    value = Math.round(n * 100);
    if (value > MAX_FIXED_CENTS) return { ok: false, error: "A fixed amount cannot exceed $10,000" };
  }

  let expiresAt: Date | null = null;
  const on = String(input.expiresOn ?? "").trim();
  if (on) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(on)) return { ok: false, error: "Expiry must be a date" };
    const end = new Date(`${on}T23:59:59.999Z`);
    if (Number.isNaN(end.getTime()) || end.toISOString().slice(0, 10) !== on) return { ok: false, error: "Expiry is not a real date" };
    if (end.getTime() <= now.getTime()) return { ok: false, error: "Expiry must be in the future" };
    expiresAt = end;
  }

  let minSubtotalCents: number | null = null;
  const min = String(input.minSpend ?? "").trim();
  if (min) {
    const m = Number(min);
    if (!Number.isFinite(m) || m < 0 || Math.round(m * 100) / 100 !== m) return { ok: false, error: "Minimum spend must be a dollar amount" };
    minSubtotalCents = m > 0 ? Math.round(m * 100) : null;
  }

  return { ok: true, value: { code, type, value, expiresAt, minSubtotalCents } };
}
