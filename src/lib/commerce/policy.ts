import type { PrismaClient } from "@prisma/client";

// Owner-controlled pricing policy, stored as a singleton row. Rates are decimal fractions (0.029 = 2.9%).
export interface PricingPolicy {
  targetMarginRate: number;           // share of retail kept as profit after fees, overhead, advertising and refunds
  paymentFeeRate: number;             // card processing rate
  paymentFeeFixedCents: number;       // fixed fee per transaction
  overheadRate: number;               // platform and returns overhead, share of retail
  advertisingRate: number;            // advertising allowance, share of retail
  refundAllowanceRate: number;        // expected refunds, share of retail
  minProfitCents: number;             // profit floor per unit after every allowance above
  maxDeliveryDays: number;            // listings slower than this are excluded
  freeShippingThresholdCents: number; // subtotal at or above which checkout ships free
  priceChangeToleranceCents: number;  // reprice moves larger than this are written to PriceChange
}

export const DEFAULT_POLICY: PricingPolicy = {
  targetMarginRate: 0.3,
  paymentFeeRate: 0.029,
  paymentFeeFixedCents: 30,
  overheadRate: 0.05,
  advertisingRate: 0,
  refundAllowanceRate: 0,
  minProfitCents: 300,
  maxDeliveryDays: 21,
  freeShippingThresholdCents: 5000,
  priceChangeToleranceCents: 50,
};

/** Returns a list of problems. An empty list means the policy can price a product. */
export function validatePolicy(p: PricingPolicy): string[] {
  const errors: string[] = [];
  const rates: [string, number][] = [
    ["Target margin", p.targetMarginRate],
    ["Payment fee", p.paymentFeeRate],
    ["Overhead", p.overheadRate],
    ["Advertising", p.advertisingRate],
    ["Refund allowance", p.refundAllowanceRate],
  ];
  for (const [name, v] of rates) {
    if (!Number.isFinite(v) || v < 0 || v >= 1) errors.push(`${name} must be from 0% up to, but not including, 100%`);
  }
  const cents: [string, number][] = [
    ["Payment fixed fee", p.paymentFeeFixedCents],
    ["Minimum profit", p.minProfitCents],
    ["Free-shipping threshold", p.freeShippingThresholdCents],
    ["Price change tolerance", p.priceChangeToleranceCents],
  ];
  for (const [name, v] of cents) {
    if (!Number.isInteger(v) || v < 0) errors.push(`${name} must be a whole number of cents, 0 or more`);
  }
  if (!Number.isInteger(p.maxDeliveryDays) || p.maxDeliveryDays < 1 || p.maxDeliveryDays > 365) {
    errors.push("Maximum delivery days must be a whole number from 1 to 365");
  }
  if (errors.length === 0) {
    const share = p.targetMarginRate + p.paymentFeeRate + p.overheadRate + p.advertisingRate + p.refundAllowanceRate;
    if (share >= 1) errors.push("Target margin plus fee and allowance rates must total less than 100%");
  }
  return errors;
}

function fromRow(row: { targetMarginRate: number; paymentFeeRate: number; paymentFeeFixedCents: number; overheadRate: number; advertisingRate: number; refundAllowanceRate: number; minProfitCents: number; maxDeliveryDays: number; freeShippingThresholdCents: number; priceChangeToleranceCents: number }): PricingPolicy {
  return {
    targetMarginRate: row.targetMarginRate,
    paymentFeeRate: row.paymentFeeRate,
    paymentFeeFixedCents: row.paymentFeeFixedCents,
    overheadRate: row.overheadRate,
    advertisingRate: row.advertisingRate,
    refundAllowanceRate: row.refundAllowanceRate,
    minProfitCents: row.minProfitCents,
    maxDeliveryDays: row.maxDeliveryDays,
    freeShippingThresholdCents: row.freeShippingThresholdCents,
    priceChangeToleranceCents: row.priceChangeToleranceCents,
  };
}

/** Reads the policy, creating the singleton with defaults on first use. */
export async function getPricingPolicy(db: PrismaClient): Promise<PricingPolicy> {
  // Same pattern as getControls: a plain read, and an atomic create-if-missing on first use (no unique-violation race).
  let row = await db.pricingPolicy.findUnique({ where: { id: "singleton" } });
  if (!row) {
    await db.pricingPolicy.createMany({ data: [{ id: "singleton" }], skipDuplicates: true });
    row = await db.pricingPolicy.findUniqueOrThrow({ where: { id: "singleton" } });
  }
  return fromRow(row);
}

/** Validates and saves the whole policy. Throws with every problem listed, and saves nothing if any exist. */
export async function savePricingPolicy(db: PrismaClient, policy: PricingPolicy): Promise<PricingPolicy> {
  const errors = validatePolicy(policy);
  if (errors.length > 0) throw new Error(errors.join("; "));
  const row = await db.pricingPolicy.upsert({
    where: { id: "singleton" },
    update: { ...policy },
    create: { id: "singleton", ...policy },
  });
  return fromRow(row);
}
