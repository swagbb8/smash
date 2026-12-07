import type { PrismaClient } from "@prisma/client";
import { PLACEHOLDER_RATE_TIERS, type RateTier } from "../shipping/weight";

export const TAX_MODES = ["OFF", "STRIPE_TAX", "TABLE"] as const;
export type TaxMode = (typeof TAX_MODES)[number];
export const SHIPPING_STRATEGIES = ["FLAT", "SUPPLIER_FREIGHT", "WEIGHT_TIERS", "HIGHER_OF"] as const;
export type ShippingStrategy = (typeof SHIPPING_STRATEGIES)[number];

export interface CheckoutSettingsValue {
  taxMode: TaxMode;
  taxShipping: boolean;
  defaultTaxCode: string | null;
  shippingStrategy: ShippingStrategy;
  flatShippingCents: number;
  handlingCents: number;
  freightMarkupBps: number;
  weightTiers: RateTier[];
}

export const DEFAULT_CHECKOUT_SETTINGS: CheckoutSettingsValue = {
  taxMode: "OFF",
  taxShipping: false,
  defaultTaxCode: null,
  shippingStrategy: "HIGHER_OF",
  flatShippingCents: 599,
  handlingCents: 0,
  freightMarkupBps: 0,
  weightTiers: [],
};

/** Stripe product tax codes look like txcd_99999999. */
export const TAX_CODE_PATTERN = /^txcd_\d{8}$/;

/** Reads tier JSON defensively: bad rows are dropped, order is made ascending. */
export function parseWeightTiers(raw: unknown): RateTier[] {
  if (!Array.isArray(raw)) return [];
  const tiers: RateTier[] = [];
  for (const t of raw) {
    if (!t || typeof t !== "object") continue;
    const { upToG, costCents } = t as Record<string, unknown>;
    if (typeof upToG === "number" && Number.isInteger(upToG) && upToG > 0 && typeof costCents === "number" && Number.isInteger(costCents) && costCents >= 0) {
      tiers.push({ upToG, costCents });
    }
  }
  return tiers.sort((a, b) => a.upToG - b.upToG);
}

/** Parses "500=3.99, 2000=5.99" (grams=dollars) from the admin form. Returns an error string on bad input. */
export function parseTierText(text: string): { ok: true; tiers: RateTier[] } | { ok: false; error: string } {
  const tiers: RateTier[] = [];
  for (const part of text.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean)) {
    const m = /^(\d{1,6})\s*=\s*(\d{1,4}(?:\.\d{1,2})?)$/.exec(part);
    if (!m) return { ok: false, error: `"${part}" is not grams=dollars (example 500=3.99)` };
    tiers.push({ upToG: Number(m[1]), costCents: Math.round(Number(m[2]) * 100) });
  }
  const sorted = [...tiers].sort((a, b) => a.upToG - b.upToG);
  for (let i = 1; i < sorted.length; i++) if (sorted[i].upToG === sorted[i - 1].upToG) return { ok: false, error: "weight limits must be unique" };
  return { ok: true, tiers: sorted };
}

export function tiersToText(tiers: RateTier[]): string {
  return tiers.map((t) => `${t.upToG}=${(t.costCents / 100).toFixed(2)}`).join(", ");
}

export function validateCheckoutSettings(s: CheckoutSettingsValue): string[] {
  const errors: string[] = [];
  if (!(TAX_MODES as readonly string[]).includes(s.taxMode)) errors.push("Choose a tax mode");
  if (!(SHIPPING_STRATEGIES as readonly string[]).includes(s.shippingStrategy)) errors.push("Choose a shipping method");
  for (const [name, v] of [["Flat shipping", s.flatShippingCents], ["Handling", s.handlingCents]] as const) {
    if (!Number.isInteger(v) || v < 0 || v > 100_000) errors.push(`${name} must be from $0 to $1,000`);
  }
  if (!Number.isInteger(s.freightMarkupBps) || s.freightMarkupBps < 0 || s.freightMarkupBps > 10_000) errors.push("Freight markup must be from 0% to 100%");
  if (s.defaultTaxCode && !TAX_CODE_PATTERN.test(s.defaultTaxCode)) errors.push("Default tax code must look like txcd_99999999");
  if ((s.shippingStrategy === "WEIGHT_TIERS") && s.weightTiers.length === 0) errors.push("Add at least one weight tier, or pick another shipping method");
  return errors;
}

type Row = { taxMode: string; taxShipping: boolean; defaultTaxCode: string | null; shippingStrategy: string; flatShippingCents: number; handlingCents: number; freightMarkupBps: number; weightTiers: unknown };

function fromRow(r: Row): CheckoutSettingsValue {
  return {
    taxMode: (TAX_MODES as readonly string[]).includes(r.taxMode) ? (r.taxMode as TaxMode) : "OFF",
    taxShipping: r.taxShipping,
    defaultTaxCode: r.defaultTaxCode,
    shippingStrategy: (SHIPPING_STRATEGIES as readonly string[]).includes(r.shippingStrategy) ? (r.shippingStrategy as ShippingStrategy) : "HIGHER_OF",
    flatShippingCents: r.flatShippingCents,
    handlingCents: r.handlingCents,
    freightMarkupBps: r.freightMarkupBps,
    weightTiers: parseWeightTiers(r.weightTiers),
  };
}

export async function getCheckoutSettings(db: PrismaClient): Promise<CheckoutSettingsValue> {
  const row = await db.checkoutSettings.upsert({ where: { id: "singleton" }, update: {}, create: { id: "singleton" } });
  return fromRow(row);
}

export async function saveCheckoutSettings(db: PrismaClient, s: CheckoutSettingsValue): Promise<CheckoutSettingsValue> {
  const errors = validateCheckoutSettings(s);
  if (errors.length > 0) throw new Error(errors.join("; "));
  const data = { ...s, weightTiers: s.weightTiers as unknown as object };
  const row = await db.checkoutSettings.upsert({ where: { id: "singleton" }, update: data, create: { id: "singleton", ...data } });
  return fromRow(row);
}

/** Suggested starting tiers shown as a hint in the admin form. Never applied automatically. */
export const SUGGESTED_TIER_HINT = tiersToText(PLACEHOLDER_RATE_TIERS.map((t, i) => ({ upToG: t.upToG, costCents: [399, 599, 899, 1299, 1999][i] ?? 1999 })));
