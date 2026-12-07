import type { PrismaClient } from "@prisma/client";
import { routeVariant } from "../automation/fulfillment";
import { shippingQuote, type ShipItem } from "../shipping/weight";
import type { CheckoutSettingsValue } from "./settings";

export type ShippingSource = "FREE_THRESHOLD" | "SUPPLIER_FREIGHT" | "WEIGHT_TIERS" | "HIGHER_OF" | "FLAT_FALLBACK";

export interface ShippingLine {
  variantId: string;
  quantity: number;
  /** Unit weight in grams, or null when the supplier never reported one. */
  weightGrams: number | null;
  /** Supplier freight per unit in cents from the cheapest in-stock route, or null when no route exists. */
  freightCentsPerUnit: number | null;
}

export interface ShippingResult {
  cents: number;
  source: ShippingSource;
  weightG: number | null;
  /** What the supplier freight alone would be (before markup), when known. */
  freightCents: number | null;
  weightCents: number | null;
}

/**
 * Pure shipping calculation. Order of precedence:
 *  1. Subtotal at or above the free-shipping threshold ships free.
 *  2. The owner's strategy picks weight tiers, supplier freight, or the higher of both. A component is used
 *     only when EVERY line has the data for it; otherwise it is treated as unknown.
 *  3. When the strategy has no usable data, the flat rate is charged (FLAT_FALLBACK).
 * Handling is added to any calculated amount, never to the flat fallback.
 */
export function computeShipping(input: { subtotalCents: number; freeThresholdCents: number; lines: ShippingLine[]; settings: CheckoutSettingsValue }): ShippingResult {
  const { settings: s, lines } = input;
  const weightKnown = lines.length > 0 && lines.every((l) => l.weightGrams !== null && l.weightGrams > 0);
  const weightG = weightKnown ? lines.reduce((n, l) => n + (l.weightGrams as number) * l.quantity, 0) : null;
  let weightCents: number | null = null;
  if (weightKnown && s.weightTiers.length > 0) {
    const items: ShipItem[] = lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity, unitWeightG: l.weightGrams as number }));
    const q = shippingQuote(items, s.weightTiers);
    weightCents = q.unratedPackages === 0 ? q.costCents : null; // a package heavier than the top tier has no rate
  }
  const freightKnown = lines.length > 0 && lines.every((l) => l.freightCentsPerUnit !== null);
  const freightCents = freightKnown ? lines.reduce((n, l) => n + (l.freightCentsPerUnit as number) * l.quantity, 0) : null;
  const freightCharge = freightCents === null ? null : Math.round((freightCents * (10_000 + s.freightMarkupBps)) / 10_000);

  const base = { weightG, freightCents, weightCents };
  if (input.subtotalCents >= input.freeThresholdCents) return { cents: 0, source: "FREE_THRESHOLD", ...base };

  const withHandling = (c: number, source: ShippingSource): ShippingResult => ({ cents: c + s.handlingCents, source, ...base });
  const fallback: ShippingResult = { cents: s.flatShippingCents, source: "FLAT_FALLBACK", ...base };
  switch (s.shippingStrategy) {
    case "FLAT":
      return fallback;
    case "SUPPLIER_FREIGHT":
      return freightCharge === null ? fallback : withHandling(freightCharge, "SUPPLIER_FREIGHT");
    case "WEIGHT_TIERS":
      return weightCents === null ? fallback : withHandling(weightCents, "WEIGHT_TIERS");
    case "HIGHER_OF":
    default:
      if (freightCharge !== null && weightCents !== null) return withHandling(Math.max(freightCharge, weightCents), "HIGHER_OF");
      if (freightCharge !== null) return withHandling(freightCharge, "SUPPLIER_FREIGHT");
      if (weightCents !== null) return withHandling(weightCents, "WEIGHT_TIERS");
      return fallback;
  }
}

export const SHIPPING_SOURCE_TEXT: Record<string, string> = {
  FREE_THRESHOLD: "Free shipping",
  SUPPLIER_FREIGHT: "Based on shipping cost for your items",
  WEIGHT_TIERS: "Based on package weight",
  HIGHER_OF: "Based on package weight and shipping cost",
  FLAT_FALLBACK: "Standard rate",
};

/** Looks up weight and supplier freight for each line, then runs the pure calculation. */
export async function quoteShipping(
  db: PrismaClient,
  lines: { variantId: string; quantity: number }[],
  ctx: { subtotalCents: number; freeThresholdCents: number; settings: CheckoutSettingsValue },
): Promise<ShippingResult> {
  const variants = await db.variant.findMany({ where: { id: { in: lines.map((l) => l.variantId) } }, select: { id: true, weightGrams: true } });
  const weight = new Map(variants.map((v) => [v.id, v.weightGrams]));
  const shipLines: ShippingLine[] = [];
  for (const l of lines) {
    const route = ctx.subtotalCents >= ctx.freeThresholdCents ? null : await routeVariant(db, l.variantId, l.quantity);
    shipLines.push({ variantId: l.variantId, quantity: l.quantity, weightGrams: weight.get(l.variantId) ?? null, freightCentsPerUnit: route ? route.shippingCents : null });
  }
  return computeShipping({ subtotalCents: ctx.subtotalCents, freeThresholdCents: ctx.freeThresholdCents, lines: shipLines, settings: ctx.settings });
}
