export interface PricingInput {
  supplierCostCents: number;  // landed product cost
  shippingCostCents: number;  // supplier freight charged to us
  targetMarginRate: number;   // e.g. 0.35 = 35% of retail price kept as margin after fees and allowances
  paymentFeeRate: number;     // e.g. 0.029 (Stripe card)
  paymentFeeFixedCents: number; // e.g. 30
  overheadRate?: number;      // platform/returns allowance as share of price, default 0.05
  advertisingRate?: number;   // advertising allowance as share of price, default 0
  refundAllowanceRate?: number; // expected refunds as share of price, default 0
  minimumRetailCents?: number;
}

/** Rates that take a share of the retail price. */
export interface ProfitRates {
  paymentFeeRate: number;
  paymentFeeFixedCents: number;
  overheadRate: number;
  advertisingRate: number;
  refundAllowanceRate: number;
}

/**
 * Solves retail price R so that after payment fees and every allowance the remaining
 * margin equals targetMarginRate of R:
 *   R = (cost + ship + fixedFee) / (1 - targetMargin - feeRate - overhead - advertising - refunds)
 * then rounds to a .99 price point.
 */
export function computeRetailPriceCents(i: PricingInput): number {
  const overhead = i.overheadRate ?? 0.05;
  const denom = 1 - i.targetMarginRate - i.paymentFeeRate - overhead - (i.advertisingRate ?? 0) - (i.refundAllowanceRate ?? 0);
  if (denom <= 0) throw new Error("Margin target and fees exceed 100% of price");
  const base = i.supplierCostCents + i.shippingCostCents + i.paymentFeeFixedCents;
  let price = Math.ceil(base / denom);
  price = Math.max(price, i.minimumRetailCents ?? 0);
  return roundUpTo99(price);
}

/** Smallest price ending in .99 that is at least the given amount. */
export function roundUpTo99(cents: number): number {
  const dollars = Math.ceil((cents - 99) / 100);
  return Math.max(dollars * 100 + 99, cents);
}

export interface ProfitInput {
  retailCents: number;
  supplierCostCents: number;
  shippingCostCents: number;
  paymentFeeRate: number;
  paymentFeeFixedCents: number;
  refundRate?: number; // expected refund share
}

export function estimateNetProfitCents(i: ProfitInput): number {
  const fees = Math.round(i.retailCents * i.paymentFeeRate) + i.paymentFeeFixedCents;
  const expectedRefund = Math.round(i.retailCents * (i.refundRate ?? 0));
  return i.retailCents - i.supplierCostCents - i.shippingCostCents - fees - expectedRefund;
}

/**
 * Profit per unit after the payment fee and every policy allowance (overhead, advertising, refunds).
 * This is the strict definition used for the minimum-profit floor, so the floor holds for any
 * smaller definition the import eligibility check uses.
 */
export function policyProfitCents(r: ProfitRates, retailCents: number, costCents: number, shippingCents: number): number {
  const fee = Math.round(retailCents * r.paymentFeeRate) + r.paymentFeeFixedCents;
  const allowances = Math.round(retailCents * (r.overheadRate + r.advertisingRate + r.refundAllowanceRate));
  return retailCents - costCents - shippingCents - fee - allowances;
}

/** Lowest .99 price whose policy profit reaches minProfitCents. */
export function minimumProfitRetailCents(r: ProfitRates, minProfitCents: number, costCents: number, shippingCents: number): number {
  const denom = 1 - r.paymentFeeRate - r.overheadRate - r.advertisingRate - r.refundAllowanceRate;
  if (denom <= 0) throw new Error("Fee and allowance rates exceed 100% of price");
  const raw = Math.ceil((costCents + shippingCents + r.paymentFeeFixedCents + minProfitCents) / denom);
  let price = roundUpTo99(raw);
  // Rounding in the fee and allowance lines can leave a cent short; step up by whole .99 points until it holds.
  while (policyProfitCents(r, price, costCents, shippingCents) < minProfitCents) price += 100;
  return price;
}

export interface GuardedPrice {
  retailCents: number;   // the price to charge
  baseCents: number;     // price from the target margin alone
  floorCents: number;    // lowest price that meets the minimum profit
  floorApplied: boolean; // true when the floor, not the target margin, set the price
}

/**
 * The price the repricing job and the importer charge. It is the target-margin price, raised
 * to the minimum-profit floor when cost or freight has risen so far that the margin target alone
 * would leave less than the minimum profit.
 */
export function guardedRetailCents(
  p: ProfitRates & { targetMarginRate: number; minProfitCents: number },
  costCents: number,
  shippingCents: number,
): GuardedPrice {
  const baseCents = computeRetailPriceCents({
    supplierCostCents: costCents,
    shippingCostCents: shippingCents,
    targetMarginRate: p.targetMarginRate,
    paymentFeeRate: p.paymentFeeRate,
    paymentFeeFixedCents: p.paymentFeeFixedCents,
    overheadRate: p.overheadRate,
    advertisingRate: p.advertisingRate,
    refundAllowanceRate: p.refundAllowanceRate,
  });
  const floorCents = minimumProfitRetailCents(p, p.minProfitCents, costCents, shippingCents);
  let retailCents = Math.max(baseCents, floorCents);
  while (policyProfitCents(p, retailCents, costCents, shippingCents) < p.minProfitCents) retailCents += 100;
  return { retailCents, baseCents, floorCents, floorApplied: retailCents > baseCents };
}
