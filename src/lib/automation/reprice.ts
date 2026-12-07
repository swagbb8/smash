import type { PrismaClient } from "@prisma/client";
import { getPricingPolicy, type PricingPolicy } from "../commerce/policy";
import { estimateNetProfitCents, guardedRetailCents } from "../commerce/pricing";
import { raiseAlert } from "./alerts";
import { autoHideProduct } from "./product-hold";

export interface RepriceReport {
  checked: number;
  unchanged: number;
  repriced: number;
  auditedChanges: number;   // repriced by more than the tolerance, so a PriceChange row was written
  floorApplied: number;     // repriced to the minimum-profit floor rather than the target margin
  skippedNoSupplier: number; // no in-stock published supplier cost to price from
  heldByLimit: number;       // change larger than maxChangePct: not applied (owner limit)
  hiddenUnprofitable: number; // products hidden because they cannot be sold at or above the minimum profit
  errors: string[];
}

/**
 * Recomputes the retail price of every variant of a published product from the current cheapest
 * in-stock supplier cost and freight. The price never falls below the minimum-profit floor.
 * Every change is applied. A PriceChange audit row is written only when the change is larger
 * than priceChangeToleranceCents, so small rounding moves do not flood the audit trail.
 * Each variant is isolated: one failure is reported and the rest continue.
 */
export async function repriceCatalog(db: PrismaClient, opts: { policy?: PricingPolicy; maxChangePct?: number } = {}): Promise<RepriceReport> {
  const policy = opts.policy ?? (await getPricingPolicy(db));
  const report: RepriceReport = { checked: 0, unchanged: 0, repriced: 0, auditedChanges: 0, floorApplied: 0, skippedNoSupplier: 0, heldByLimit: 0, hiddenUnprofitable: 0, errors: [] };
  const held: { variantId: string; from: number; to: number; pct: number }[] = [];
  const toHide = new Map<string, string>();

  const variants = await db.variant.findMany({
    where: { product: { published: true } },
    select: {
      id: true,
      productId: true,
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
      // Owner limit on how far one run may move a price. A larger move is held (not applied) and reported.
      // If the price it is stuck at cannot earn the minimum profit, the product is hidden from sale instead.
      if (opts.maxChangePct !== undefined && v.priceCents > 0) {
        const pct = (Math.abs(delta) / v.priceCents) * 100;
        if (pct > opts.maxChangePct) {
          report.heldByLimit++;
          if (held.length < 50) held.push({ variantId: v.id, from: v.priceCents, to: g.retailCents, pct: Math.round(pct * 10) / 10 });
          const netAtCurrent = estimateNetProfitCents({ retailCents: v.priceCents, supplierCostCents: best.costCents, shippingCostCents: best.shippingCents, paymentFeeRate: policy.paymentFeeRate, paymentFeeFixedCents: policy.paymentFeeFixedCents });
          if (netAtCurrent < policy.minProfitCents) {
            toHide.set(v.productId, `at $${(v.priceCents / 100).toFixed(2)} it earns $${(netAtCurrent / 100).toFixed(2)}, below the $${(policy.minProfitCents / 100).toFixed(2)} minimum profit, and the needed price ($${(g.retailCents / 100).toFixed(2)}, ${pct.toFixed(1)}% change) is over the ${opts.maxChangePct}% per-run limit`);
          }
          continue;
        }
      }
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
  for (const [productId, reason] of toHide) {
    try {
      await autoHideProduct(db, productId, reason);
      report.hiddenUnprofitable++;
    } catch (e) {
      report.errors.push(`hide ${productId}: ${(e as Error).message}`);
    }
  }
  if (held.length) {
    await raiseAlert(db, {
      kind: "limit.reached", severity: "warning", dedupeKey: "limit.reached:price-change", subject: "Limit reached: price change",
      message: `${report.heldByLimit} price change(s) were larger than the ${opts.maxChangePct}% per-run limit and were not applied${report.hiddenUnprofitable ? `; ${report.hiddenUnprofitable} product(s) were hidden because they cannot be sold at the minimum profit` : ""}. Raise the limit on the Automation page to let them through.`,
      detail: { held },
    });
  }
  return report;
}
