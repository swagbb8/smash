import type { Prisma, PrismaClient } from "@prisma/client";
import { raiseOwnerAlert } from "../email/owner-alerts";
import type { SupplierAdapter } from "../supplier/types";
import { evaluateEligibility } from "../commerce/catalog-rules";
import { estimateNetProfitCents } from "../commerce/pricing";
import { refreshProductCompliance } from "../compliance/evaluate";
import { getPricingPolicy, type PricingPolicy } from "../commerce/policy";
import { RateBudgetError } from "./rate";

export interface SyncReport {
  supplier: string;
  checked: number;
  unpublished: number;
  /** Listings whose supplier cost changed (selling prices then follow through the reprice job and its safety limits). */
  repriced: number;
  /** Listings checked and still sellable with no cost change. */
  unchanged?: number;
  /** Listings whose product is held, blocked or quarantined by compliance (not an error; the product is just not sellable). */
  held?: number;
  errors: string[];
}

/**
 * Refreshes stock and cost for every published listing of one supplier.
 * Unpublishes listings that are out of stock, unprofitable, or no longer eligible.
 * Each listing is isolated: an error on one never stops the others.
 */
export async function syncSupplierInventory(
  db: PrismaClient,
  adapter: SupplierAdapter,
  policyOverride?: PricingPolicy,
  opts: { deadline?: number; batchSize?: number } = {},
): Promise<SyncReport> {
  const policy = policyOverride ?? (await getPricingPolicy(db));
  const report: SyncReport = { supplier: adapter.code, checked: 0, unpublished: 0, repriced: 0, errors: [] };
  const supplier = await db.supplier.findUnique({ where: { code: adapter.code } });
  if (!supplier) return report;

  // Oldest-checked first, in batches, so a catalogue of any size is refreshed in rotation: a run that stops at
  // its time budget leaves the unchecked listings at the front of the queue for the next run (lastCheckedAt is the cursor).
  const runStart = new Date();
  const touch = () => new Date(Math.max(Date.now(), runStart.getTime() + 1));
  const batchSize = opts.batchSize ?? 200;
  for (;;) {
    if (opts.deadline && Date.now() > opts.deadline) {
      report.errors.push("time budget reached; the next run continues the refresh");
      break;
    }
    const listings = await db.supplierListing.findMany({
      where: { supplierId: supplier.id, status: "PUBLISHED", OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: runStart } }] },
      include: { variants: { include: { variant: true } }, product: true },
      orderBy: [{ lastCheckedAt: { sort: "asc", nulls: "first" } }, { id: "asc" }],
      take: batchSize,
    });
    if (listings.length === 0) break;
    if ((await syncBatch(db, adapter, policy, listings, report, touch, opts.deadline)) === false) break;
  }
  return report;
}

type SyncListing = Prisma.SupplierListingGetPayload<{ include: { variants: { include: { variant: true } }; product: true } }>;

async function syncBatch(db: PrismaClient, adapter: SupplierAdapter, policy: PricingPolicy, listings: SyncListing[], report: SyncReport, touch: () => Date, deadline?: number): Promise<boolean> {
  for (const l of listings) {
    // Checked per listing, not per batch: one batch of 200 can outlast a short run's budget (a local slice was killed at its timeout).
    if (deadline && Date.now() > deadline) {
      report.errors.push("time budget reached; the next run continues the refresh");
      return false;
    }
    report.checked++;
    try {
      const detail = await adapter.getProduct(l.externalId);
      if (!detail) {
        await unpublishListing(db, l.id, l.productId, "supplier product no longer available");
        report.unpublished++;
        continue;
      }
      const byVid = new Map(detail.variants.map((v) => [v.externalVariantId, v]));
      let totalStock = 0;
      let cheapestCost = Number.POSITIVE_INFINITY;
      for (const sv of l.variants) {
        const fresh = byVid.get(sv.externalVariantId);
        const stock = fresh?.stock ?? 0;
        const cost = fresh?.costCents ?? sv.costCents;
        totalStock += stock;
        if (stock > 0) cheapestCost = Math.min(cheapestCost, cost);
        await db.supplierVariant.update({ where: { id: sv.id }, data: { stock, costCents: cost } });
        await db.variant.update({
          where: { id: sv.variantId },
          data: { available: stock > 0 && sv.variant.priceCents > cost },
        });
      }
      const cost = Number.isFinite(cheapestCost) ? cheapestCost : l.costCents;
      const retail = Math.max(...l.variants.map((v) => v.variant.priceCents));
      const net = estimateNetProfitCents({
        retailCents: retail,
        supplierCostCents: cost,
        shippingCostCents: l.shippingCents,
        paymentFeeRate: policy.paymentFeeRate,
        paymentFeeFixedCents: policy.paymentFeeFixedCents,
      });
      const elig = evaluateEligibility({
        title: l.product.title,
        brand: l.product.brand ?? undefined,
        imageUrls: l.product.imageUrls,
        supplierRestricted: detail.restricted,
        supplierRecalled: detail.recalled,
        stock: totalStock,
        costCents: cost + l.shippingCents,
        retailCents: retail,
        minProfitCents: policy.minProfitCents,
        netProfitCents: net,
        maxDeliveryDays: policy.maxDeliveryDays,
        deliveryMaxDays: l.deliveryDaysMax ?? undefined,
      });
      const costChanged = Number.isFinite(cheapestCost) && cheapestCost !== l.costCents;
      await db.supplierListing.update({
        where: { id: l.id },
        data: { costCents: Number.isFinite(cheapestCost) ? cheapestCost : l.costCents, lastCheckedAt: touch() },
      });
      // Re-run the compliance gate with the supplier's latest restricted/recalled flags; a new recall flag blocks the product.
      const gate = await refreshProductCompliance(db, l.productId, { supplierRestricted: detail.restricted, supplierRecalled: detail.recalled });
      await db.supplierListing.update({ where: { id: l.id }, data: { rawPayload: { reasons: [], restricted: !!detail.restricted, recalled: !!detail.recalled } } });
      // A held/blocked product is already unsellable through Product.complianceStatus; the listing stays PUBLISHED so
      // clearing the case later makes the product sellable again without another import.
      if (gate.status !== "CLEARED") {
        report.held = (report.held ?? 0) + 1;
      } else if (!elig.eligible) {
        await unpublishListing(db, l.id, l.productId, elig.reasons.join("; "));
        report.unpublished++;
        if (elig.reasons.some((r) => r === "net profit below minimum" || r === "retail price not above cost")) {
          // One alert per supplier per day (its count grows), so a bad price change never means hundreds of emails.
          await raiseOwnerAlert(db, { kind: "product.hidden", dedupeKey: `product.hidden:${adapter.code}:${new Date().toISOString().slice(0, 10)}`, subject: `Products hidden as unprofitable (${adapter.code})`, message: `Products from ${adapter.code} were hidden automatically because they would lose money. Latest: ${l.product.title}.` });
        }
      } else if (costChanged) {
        report.repriced++;
      } else {
        report.unchanged = (report.unchanged ?? 0) + 1;
      }
    } catch (e) {
      if (e instanceof RateBudgetError) {
        // Budget spent: leave this and the remaining listings at the front of the queue for the next run.
        report.checked--;
        report.errors.push(`time budget reached (${e.message}); the next run continues the refresh`);
        return false;
      }
      report.errors.push(`${l.externalId}: ${(e as Error).message}`);
      // Move it to the back of the queue so one failing listing cannot stall the rotation; it is retried next pass.
      await db.supplierListing.update({ where: { id: l.id }, data: { lastCheckedAt: touch() } }).catch(() => {});
    }
  }
  return true;
}

async function unpublishListing(db: PrismaClient, listingId: string, productId: string, reason: string) {
  await db.supplierListing.update({
    where: { id: listingId },
    data: { status: "UNPUBLISHED", rawPayload: { reasons: [reason] } },
  });
  const remaining = await db.supplierListing.count({ where: { productId, status: "PUBLISHED" } });
  if (remaining === 0) {
    await db.product.update({ where: { id: productId }, data: { published: false } });
    await db.variant.updateMany({ where: { productId }, data: { available: false } });
  }
}
