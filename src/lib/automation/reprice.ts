import type { PrismaClient } from "@prisma/client";
import { getPricingPolicy, type PricingPolicy } from "../commerce/policy";
import { guardedRetailCents } from "../commerce/pricing";

export interface RepriceReport {
  checked: number;
  unchanged: number;
  repriced: number;
  auditedChanges: number;   // repriced by more than the tolerance, so a PriceChange row was written
  floorApplied: number;     // repriced to the minimum-profit floor rather than the target margin
  skippedNoSupplier: number; // no in-stock published supplier cost to price from
  errors: string[];
}

/**
 * Recomputes the retail price of every variant of a published product from the current cheapest
 * in-stock supplier cost and freight. The price never falls below the minimum-profit floor.
 * Every change is applied. A PriceChange audit row is written only when the change is larger
 * than priceChangeToleranceCents, so small rounding moves do not flood the audit trail.
 * Each variant is isolated: one failure is reported and the rest continue.
 */
export async function repriceCatalog(db: PrismaClient, opts: { policy?: PricingPolicy } = {}): Promise<RepriceReport> {
  const policy = opts.policy ?? (await getPricingPolicy(db));
  const report: RepriceReport = { checked: 0, unchanged: 0, repriced: 0, auditedChanges: 0, floorApplied: 0, skippedNoSupplier: 0, errors: [] };

  const variants = await db.variant.findMany({
    where: { product: { published: true } },
    select: {
      id: true,
      priceCents: true,
      listingVariants: {
        where: { stock: { gt: 0 }, listing: { status: "PUBLISHED" } },
        select: { costCents: true, listing: { select: { shippingCents: true } } },
      },
    },
  });

  for (const v of variants) {
    report.checked++;
    try {
      // Cheapest landed cost across the in-stock, published supplier listings for this variant.
      const best = v.listingVariants
        .map((sv) => ({ costCents: sv.costCents, shippingCents: sv.listing.shippingCents }))
        .sort((a, b) => a.costCents + a.shippingCents - (b.costCents + b.shippingCents))[0];
      if (!best) {
        report.skippedNoSupplier++;
        continue;
      }
      const g = guardedRetailCents(policy, best.costCents, best.shippingCents);
      if (g.retailCents === v.priceCents) {
        report.unchanged++;
        continue;
      }
      const delta = g.retailCents - v.priceCents;
      const audited = Math.abs(delta) > policy.priceChangeToleranceCents;
      await db.$transaction(async (tx) => {
        await tx.variant.update({ where: { id: v.id }, data: { priceCents: g.retailCents } });
        if (audited) {
          await tx.priceChange.create({
            data: {
              variantId: v.id,
              oldPriceCents: v.priceCents,
              newPriceCents: g.retailCents,
              supplierCostCents: best.costCents,
              shippingCents: best.shippingCents,
              floorApplied: g.floorApplied,
              reason: g.floorApplied ? "MIN_PROFIT_FLOOR" : "COST_OR_FREIGHT_CHANGE",
            },
          });
        }
      });
      report.repriced++;
      if (audited) report.auditedChanges++;
      if (g.floorApplied) report.floorApplied++;
    } catch (e) {
      report.errors.push(`${v.id}: ${(e as Error).message}`);
    }
  }
  return report;
}
