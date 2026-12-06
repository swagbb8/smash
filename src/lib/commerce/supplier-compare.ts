import type { PrismaClient } from "@prisma/client";
import { getPricingPolicy } from "./policy";

export interface ComparableListing {
  supplierCode: string;
  supplierName: string;
  supplierEnabled: boolean;
  listingStatus: string;      // PENDING | PUBLISHED | UNPUBLISHED | EXCLUDED
  costCents: number;          // product cost, cheapest verified
  shippingCents: number;      // freight quote
  deliveryDaysMax: number | null;
  reliabilityScore: number;   // 0..1, same default as routing (0.5) when unknown
  inStockUnits: number;
}

export interface ComparedListing extends ComparableListing {
  landedCents: number;
  eligible: boolean;
  reasons: string[];          // why the listing is not eligible; empty when eligible
  cheapestEligible: boolean;
}

export interface SupplierComparison {
  rows: ComparedListing[];           // eligible listings first, cheapest landed cost first
  cheapestEligibleCode: string | null;
  eligibleCount: number;
}

/** Why a listing cannot be used to fulfil an order right now. Empty means eligible. */
export function ineligibilityReasons(l: ComparableListing, maxDeliveryDays: number): string[] {
  const reasons: string[] = [];
  if (!l.supplierEnabled) reasons.push("supplier is disabled");
  if (l.listingStatus !== "PUBLISHED") {
    reasons.push(l.listingStatus === "PENDING" ? "not yet verified" : `listing is ${l.listingStatus.toLowerCase()}`);
  }
  if (l.inStockUnits <= 0) reasons.push("no stock");
  if (l.deliveryDaysMax !== null && l.deliveryDaysMax > maxDeliveryDays) {
    reasons.push(`delivery ${l.deliveryDaysMax} days exceeds ${maxDeliveryDays}`);
  }
  return reasons;
}

/**
 * Ranks the supplier listings of one product. The cheapest eligible listing wins on landed cost
 * (product plus freight). Ties go to the more reliable supplier, then the faster one.
 * Ineligible listings are shown with their reasons and never chosen.
 */
export function compareSupplierListings(listings: ComparableListing[], opts: { maxDeliveryDays: number }): SupplierComparison {
  const rows: ComparedListing[] = listings.map((l) => {
    const reasons = ineligibilityReasons(l, opts.maxDeliveryDays);
    return { ...l, landedCents: l.costCents + l.shippingCents, eligible: reasons.length === 0, reasons, cheapestEligible: false };
  });
  const eligible = rows
    .filter((r) => r.eligible)
    .sort((a, b) =>
      a.landedCents - b.landedCents ||
      b.reliabilityScore - a.reliabilityScore ||
      (a.deliveryDaysMax ?? Number.MAX_SAFE_INTEGER) - (b.deliveryDaysMax ?? Number.MAX_SAFE_INTEGER) ||
      a.supplierCode.localeCompare(b.supplierCode));
  const best = eligible[0];
  if (best) best.cheapestEligible = true;
  rows.sort((a, b) =>
    Number(b.eligible) - Number(a.eligible) ||
    a.landedCents - b.landedCents ||
    a.supplierCode.localeCompare(b.supplierCode));
  return { rows, cheapestEligibleCode: best?.supplierCode ?? null, eligibleCount: eligible.length };
}

export interface ProductComparison extends SupplierComparison {
  productId: string;
  title: string;
  dedupeKey: string;
  published: boolean;
}

/**
 * Products with more than one supplier listing. Products are already merged by dedupeKey on import,
 * so each product is one dedupe cluster.
 */
export async function loadSupplierComparisons(db: PrismaClient, maxDeliveryDays?: number): Promise<ProductComparison[]> {
  const limit = maxDeliveryDays ?? (await getPricingPolicy(db)).maxDeliveryDays;
  const products = await db.product.findMany({
    where: { listings: { some: {} } },
    select: {
      id: true,
      title: true,
      dedupeKey: true,
      published: true,
      listings: {
        select: {
          status: true,
          costCents: true,
          shippingCents: true,
          deliveryDaysMax: true,
          supplier: { select: { code: true, name: true, enabled: true, reliability: { select: { score: true } } } },
          variants: { select: { stock: true } },
        },
      },
    },
    orderBy: { title: "asc" },
  });
  return products
    .filter((p) => p.listings.length > 1)
    .map((p) => {
      const cmp = compareSupplierListings(
        p.listings.map((l) => ({
          supplierCode: l.supplier.code,
          supplierName: l.supplier.name,
          supplierEnabled: l.supplier.enabled,
          listingStatus: l.status,
          costCents: l.costCents,
          shippingCents: l.shippingCents,
          deliveryDaysMax: l.deliveryDaysMax,
          reliabilityScore: l.supplier.reliability?.score ?? 0.5,
          inStockUnits: l.variants.reduce((s, v) => s + v.stock, 0),
        })),
        { maxDeliveryDays: limit },
      );
      return { productId: p.id, title: p.title, dedupeKey: p.dedupeKey, published: p.published, ...cmp };
    });
}
