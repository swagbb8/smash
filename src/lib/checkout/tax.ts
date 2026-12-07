import type { PrismaClient } from "@prisma/client";
import { TAX_CODE_PATTERN, type CheckoutSettingsValue, type TaxMode } from "./settings";

export type TaxStatus = "NONE" | "CALCULATED" | "NO_NEXUS" | "UNCONFIGURED" | "STRIPE_PENDING" | "STRIPE_CALCULATED";

export interface TaxRateRow { jurisdiction: string; rateBps: number; registered: boolean }

export interface TaxResult {
  mode: TaxMode;
  taxCents: number;
  status: TaxStatus;
  jurisdiction: string | null;
  rateBps: number | null;
}

/** Normalises "il", " IL " to "US-IL". Anything that is not a two-letter US state code returns null. */
export function stateJurisdiction(state: string | null | undefined): string | null {
  const s = (state ?? "").trim().toUpperCase();
  return /^[A-Z]{2}$/.test(s) ? `US-${s}` : null;
}

/**
 * Pure tax calculation.
 *  - OFF: no tax.
 *  - STRIPE_TAX: Stripe computes tax from the address on its payment page, so nothing is known here.
 *  - TABLE: owner rate per state. A state with no registered row collects nothing (NO_NEXUS).
 *    A registered state needs a state choice; without one the status is UNCONFIGURED and no tax is added.
 */
export function computeTax(input: { mode: TaxMode; taxableCents: number; state?: string | null; rates: TaxRateRow[] }): TaxResult {
  const none = { jurisdiction: null, rateBps: null } as const;
  if (input.mode === "OFF") return { mode: "OFF", taxCents: 0, status: "NONE", ...none };
  if (input.mode === "STRIPE_TAX") return { mode: "STRIPE_TAX", taxCents: 0, status: "STRIPE_PENDING", ...none };
  const jurisdiction = stateJurisdiction(input.state);
  if (!jurisdiction) return { mode: "TABLE", taxCents: 0, status: "UNCONFIGURED", ...none };
  const row = input.rates.find((r) => r.jurisdiction === jurisdiction);
  if (!row || !row.registered) return { mode: "TABLE", taxCents: 0, status: "NO_NEXUS", jurisdiction, rateBps: null };
  const taxCents = Math.round((Math.max(0, input.taxableCents) * row.rateBps) / 10_000);
  return { mode: "TABLE", taxCents, status: "CALCULATED", jurisdiction, rateBps: row.rateBps };
}

/** Taxable base: merchandise after discount, plus shipping only when the owner taxes shipping. Never negative. */
export function taxableBase(input: { subtotalCents: number; discountCents: number; shippingCents: number; taxShipping: boolean }): number {
  return Math.max(0, input.subtotalCents - input.discountCents + (input.taxShipping ? input.shippingCents : 0));
}

export async function loadTaxRates(db: PrismaClient): Promise<TaxRateRow[]> {
  return db.taxRate.findMany({ select: { jurisdiction: true, rateBps: true, registered: true }, orderBy: { jurisdiction: "asc" } });
}

/** True when the table has at least one registered state, so a buyer's state choice matters. */
export const tableNeedsState = (rates: TaxRateRow[]) => rates.some((r) => r.registered);

/**
 * Stripe product tax code for a product. The compliance branch adds Product.taxCode; until that merges the
 * field does not exist, so it is read tolerantly. Falls back to the owner default, then to Stripe's own default.
 */
export function productTaxCode(product: object | null | undefined, settings: Pick<CheckoutSettingsValue, "defaultTaxCode">): string | undefined {
  const fromProduct = (product as { taxCode?: unknown } | null | undefined)?.taxCode;
  if (typeof fromProduct === "string" && TAX_CODE_PATTERN.test(fromProduct)) return fromProduct;
  return settings.defaultTaxCode && TAX_CODE_PATTERN.test(settings.defaultTaxCode) ? settings.defaultTaxCode : undefined;
}

/** Stripe tax code for shipping charges. */
export const STRIPE_SHIPPING_TAX_CODE = "txcd_92010001";

/** Reads the state out of Stripe's address object (two-letter code), for comparing with what was quoted. */
export function stateFromAddress(addr: unknown): string | null {
  const s = (addr as { state?: unknown } | null | undefined)?.state;
  return typeof s === "string" && /^[A-Za-z]{2}$/.test(s.trim()) ? s.trim().toUpperCase() : null;
}
