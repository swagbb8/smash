import type { PrismaClient } from "@prisma/client";
import { minimumProfitRetailCents } from "../commerce/pricing";
import type { PricingPolicy } from "../commerce/policy";

/**
 * The most a discount can take off these lines while every unit still earns the policy's minimum profit:
 * for each unit, its price minus the lowest price that meets the minimum profit at its cheapest in-stock landed cost.
 * A unit with no known supplier cost has no headroom, so a guarded discount never touches it.
 */
export async function safeDiscountHeadroomCents(
  db: PrismaClient,
  lines: { variantId: string; quantity: number; unitPriceCents: number }[],
  policy: PricingPolicy,
): Promise<number> {
  if (lines.length === 0) return 0;
  const costs = await db.supplierVariant.findMany({
    where: { variantId: { in: lines.map((l) => l.variantId) }, stock: { gt: 0 }, listing: { status: "PUBLISHED" } },
    select: { variantId: true, costCents: true, listing: { select: { shippingCents: true } } },
  });
  let headroom = 0;
  for (const l of lines) {
    const landed = costs
      .filter((c) => c.variantId === l.variantId)
      .map((c) => ({ cost: c.costCents, ship: c.listing.shippingCents }))
      .sort((a, b) => a.cost + a.ship - (b.cost + b.ship))[0];
    if (!landed) continue;
    const floor = minimumProfitRetailCents(policy, policy.minProfitCents, landed.cost, landed.ship);
    headroom += Math.max(0, l.unitPriceCents - floor) * l.quantity;
  }
  return headroom;
}
