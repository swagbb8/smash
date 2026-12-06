export interface PricingInput {
  supplierCostCents: number;  // landed product cost
  shippingCostCents: number;  // supplier freight charged to us
  targetMarginRate: number;   // e.g. 0.35 = 35% of retail price kept as gross margin after costs
  paymentFeeRate: number;     // e.g. 0.029 (Stripe card)
  paymentFeeFixedCents: number; // e.g. 30
  overheadRate?: number;      // platform/ads/returns allowance as share of price, default 0.05
  minimumRetailCents?: number;
}

/**
 * Solves retail price R so that after payment fees and overhead the remaining
 * margin equals targetMarginRate of R:
 *   R = (cost + ship + fixedFee) / (1 - targetMargin - feeRate - overheadRate)
 * then rounds to a .99 price point.
 */
export function computeRetailPriceCents(i: PricingInput): number {
  const overhead = i.overheadRate ?? 0.05;
  const denom = 1 - i.targetMarginRate - i.paymentFeeRate - overhead;
  if (denom <= 0) throw new Error("Margin target and fees exceed 100% of price");
  const base = i.supplierCostCents + i.shippingCostCents + i.paymentFeeFixedCents;
  let price = Math.ceil(base / denom);
  price = Math.max(price, i.minimumRetailCents ?? 0);
  // .99 price point: round up to next X.99
  const dollars = Math.ceil((price - 99) / 100);
  return Math.max(dollars * 100 + 99, price);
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
