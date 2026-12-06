// Shipping cost from actual package weight, not product count.
// Rate tables here are PLACEHOLDERS for structure only. Replace with carrier or supplier-quoted rates
// before publishing. Every quote produced with placeholder rates is flagged as estimated.

export interface ShipItem {
  variantId: string;
  quantity: number;
  unitWeightG: number;          // weight of one sellable unit including its own packaging
  unitsPerCase?: number;        // e.g. 12 for a beverage case; 1 or undefined = sold singly
  caseWeightG?: number;         // weight of a full shipping case (may exceed units × unit weight)
  dimsCm?: [number, number, number]; // one unit's box dimensions, used for dimensional weight
}

export interface ShipmentPlan {
  packages: { weightG: number; dimWeightG: number; chargeableG: number; units: number }[];
  totalChargeableG: number;
}

/** Dimensional-weight divisor: 5000 cm³ per kg (common carrier convention). Confirm with your carrier. */
export const DIM_DIVISOR_CM3_PER_KG = 5000;

/**
 * Packs units into cases first (cases are the physical package when unitsPerCase is set),
 * then computes chargeable weight = max(actual, dimensional) per package.
 */
export function planShipment(items: ShipItem[], maxPackageG = 30000): ShipmentPlan {
  const packages: ShipmentPlan["packages"] = [];
  for (const it of items) {
    if (it.quantity <= 0) continue;
    if (it.unitsPerCase && it.unitsPerCase > 0) {
      const fullCases = Math.floor(it.quantity / it.unitsPerCase);
      const rest = it.quantity % it.unitsPerCase;
      const caseW = it.caseWeightG ?? it.unitWeightG * it.unitsPerCase;
      for (let i = 0; i < fullCases; i++) packages.push(boxFor(caseW, it.dimsCm, it.unitsPerCase));
      if (rest > 0) packages.push(boxFor(it.unitWeightG * rest, it.dimsCm, rest));
    } else {
      const perPkg = Math.max(1, Math.floor(maxPackageG / Math.max(1, it.unitWeightG)));
      let remaining = it.quantity;
      while (remaining > 0) {
        const n = Math.min(perPkg, remaining);
        packages.push(boxFor(it.unitWeightG * n, it.dimsCm, n));
        remaining -= n;
      }
    }
  }
  return { packages, totalChargeableG: packages.reduce((s, p) => s + p.chargeableG, 0) };
}

function boxFor(actualG: number, dims: [number, number, number] | undefined, units: number) {
  // Dimensional weight scales with the number of units stacked in the box (simple proportional model).
  const dimWeightG = dims ? Math.round(((dims[0] * dims[1] * dims[2] * units) / DIM_DIVISOR_CM3_PER_KG) * 1000) : 0;
  return { weightG: Math.round(actualG), dimWeightG, chargeableG: Math.max(Math.round(actualG), dimWeightG), units };
}

export interface RateTier { upToG: number; costCents: number }

/** PLACEHOLDER tiers. Replace with quoted rates. Used only to show the structure of the calculation. */
export const PLACEHOLDER_RATE_TIERS: RateTier[] = [
  { upToG: 500, costCents: 0 },
  { upToG: 2000, costCents: 0 },
  { upToG: 5000, costCents: 0 },
  { upToG: 10000, costCents: 0 },
  { upToG: 30000, costCents: 0 },
];

/** Cost per package, by its chargeable weight. Returns null when no tier covers the weight. */
export function packageRateCents(chargeableG: number, tiers: RateTier[]): number | null {
  const t = tiers.find((x) => chargeableG <= x.upToG);
  return t ? t.costCents : null;
}

export function shippingQuote(items: ShipItem[], tiers: RateTier[], opts: { maxPackageG?: number } = {}) {
  const plan = planShipment(items, opts.maxPackageG);
  let cents = 0;
  let unrated = 0;
  for (const p of plan.packages) {
    const c = packageRateCents(p.chargeableG, tiers);
    if (c === null) unrated++;
    else cents += c;
  }
  return { ...plan, costCents: cents, unratedPackages: unrated, estimated: true as const };
}
