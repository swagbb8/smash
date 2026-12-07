import type { Prisma, PrismaClient } from "@prisma/client";
import type { SupplierAdapter, SupplierProductDetail } from "../supplier/types";
import { estimateNetProfitCents, guardedRetailCents } from "../commerce/pricing";
import { dedupeKey, evaluateEligibility } from "../commerce/catalog-rules";
import { getPricingPolicy, type PricingPolicy } from "../commerce/policy";
import { RateBudgetError } from "./rate";

export { DEFAULT_POLICY, type PricingPolicy } from "../commerce/policy";

export interface ImportReport {
  supplier: string;
  scanned: number;
  published: number;
  excluded: number;
  merged: number;
  errors: { externalId?: string; message: string }[];
  /** Set when resuming from a stored cursor: the page each keyword started from. */
  resumedFrom?: Record<string, number>;
  /** True when every keyword finished its pass (or is waiting out the rescan interval). */
  complete?: boolean;
}

/** After a full pass over a supplier's catalogue, discovery waits this long before starting another pass. */
export const DEFAULT_RESCAN_AFTER_MS = 7 * 24 * 3_600_000;

/**
 * Imports products from one supplier. Errors are caught per product, so one bad item
 * or an unreachable supplier never breaks the rest of the site.
 */
export async function importFromSupplier(
  db: PrismaClient,
  adapter: SupplierAdapter,
  opts: { keywords?: string[]; pagesPerKeyword?: number; pageSize?: number; policy?: PricingPolicy; deadline?: number; resume?: boolean; rescanAfterMs?: number; maxPages?: number } = {},
): Promise<ImportReport> {
  const policy = opts.policy ?? (await getPricingPolicy(db));
  const report: ImportReport = { supplier: adapter.code, scanned: 0, published: 0, excluded: 0, merged: 0, errors: [] };
  const supplier = await db.supplier.upsert({
    where: { code: adapter.code },
    update: {},
    create: { code: adapter.code, name: adapter.name, enabled: true },
  });

  const keywords = opts.keywords?.length ? opts.keywords : [""];
  let pagesThisRun = 0;
  report.complete = true;
  for (const keyword of keywords) {
    // No product cap: pages are read until the supplier returns an empty page or the time budget ends.
    // With resume, a cursor row records the next page after every page, so a stopped or crashed run is
    // continued by the next one instead of re-reading from page 1. A page that was only half done is
    // simply read again; every write is an upsert keyed on supplier id, so that is harmless.
    let startPage = 1;
    let cursor: { id: string } | null = null;
    if (opts.resume) {
      let c = await db.discoveryCursor.upsert({ where: { supplier_keyword: { supplier: adapter.code, keyword } }, update: {}, create: { supplier: adapter.code, keyword } });
      if (c.completedAt) {
        if (Date.now() - c.completedAt.getTime() < (opts.rescanAfterMs ?? DEFAULT_RESCAN_AFTER_MS)) continue; // finished recently; nothing to scan
        c = await db.discoveryCursor.update({ where: { id: c.id }, data: { nextPage: 1, scanned: 0, completedAt: null } });
      }
      cursor = c;
      startPage = c.nextPage;
      (report.resumedFrom ??= {})[keyword] = startPage;
    }
    for (let page = startPage; page <= (opts.pagesPerKeyword ?? Number.MAX_SAFE_INTEGER); page++) {
      if ((opts.deadline && Date.now() > opts.deadline) || (opts.maxPages && pagesThisRun >= opts.maxPages)) {
        report.errors.push({ message: "time budget reached; the next run continues the import" });
        report.complete = false;
        return report;
      }
      pagesThisRun++;
      let summaries;
      try {
        summaries = await adapter.searchProducts({ keyword: keyword || undefined, page, pageSize: opts.pageSize ?? 50 });
      } catch (e) {
        report.errors.push({ message: `search failed: ${(e as Error).message}` });
        report.complete = false;
        break; // this supplier/keyword is unavailable; the cursor stays on this page for the next run
      }
      if (summaries.length === 0) {
        if (cursor) await db.discoveryCursor.update({ where: { id: cursor.id }, data: { completedAt: new Date(), passes: { increment: 1 } } });
        break;
      }
      for (const s of summaries) {
        report.scanned++;
        try {
          const detail = await adapter.getProduct(s.externalId);
          if (!detail) continue;
          await upsertDetail(db, adapter, supplier.id, detail, policy, report);
        } catch (e) {
          if (e instanceof RateBudgetError) {
            // Out of supplier budget: stop without moving the cursor, so this page is read again next run.
            report.errors.push({ message: `${e.message}; the next run continues from page ${page}` });
            report.complete = false;
            return report;
          }
          report.errors.push({ externalId: s.externalId, message: (e as Error).message });
        }
      }
      if (cursor) await db.discoveryCursor.update({ where: { id: cursor.id }, data: { nextPage: page + 1, scanned: { increment: summaries.length } } });
    }
  }
  return report;
}

async function upsertDetail(
  db: PrismaClient,
  adapter: SupplierAdapter,
  supplierId: string,
  d: SupplierProductDetail,
  policy: PricingPolicy,
  report: ImportReport,
) {
  const inStock = d.variants.filter((v) => v.stock > 0);
  const cheapest = [...(inStock.length ? inStock : d.variants)].sort((a, b) => a.costCents - b.costCents)[0];
  if (!cheapest) {
    report.excluded++;
    return;
  }

  // Freight estimate for the cheapest variant to the default market.
  let shippingCents = 0;
  let maxDays: number | undefined;
  try {
    const quotes = await adapter.getFreight({
      destinationCountry: "US",
      items: [{ externalVariantId: cheapest.externalVariantId, quantity: 1 }],
    });
    const q = quotes.sort((a, b) => a.costCents - b.costCents)[0];
    if (q) {
      shippingCents = q.costCents;
      maxDays = q.maxDays;
    }
  } catch (e) {
    if (e instanceof RateBudgetError) throw e; // not a missing quote: the caller stops and retries later
    // Freight unavailable: keep the listing out of publication until a quote exists.
    report.excluded++;
    report.errors.push({ externalId: d.externalId, message: "freight quote unavailable" });
    return;
  }

  // Same price the repricing job would set: target margin, raised to the minimum-profit floor.
  const retailCents = guardedRetailCents(policy, cheapest.costCents, shippingCents).retailCents;
  const netProfitCents = estimateNetProfitCents({
    retailCents,
    supplierCostCents: cheapest.costCents,
    shippingCostCents: shippingCents,
    paymentFeeRate: policy.paymentFeeRate,
    paymentFeeFixedCents: policy.paymentFeeFixedCents,
  });

  const eligibility = evaluateEligibility({
    title: d.title,
    brand: d.brand,
    imageUrls: d.imageUrls,
    supplierRestricted: d.restricted,
    supplierRecalled: d.recalled,
    stock: inStock.reduce((s, v) => s + v.stock, 0),
    costCents: cheapest.costCents + shippingCents,
    retailCents,
    minProfitCents: policy.minProfitCents,
    netProfitCents,
    deliveryMaxDays: maxDays,
    maxDeliveryDays: policy.maxDeliveryDays,
  });

  const key = dedupeKey(d.title, d.brand);
  // Duplicate detection: an existing canonical product with the same key absorbs this supplier as an extra listing.
  let product = await db.product.findUnique({ where: { dedupeKey: key } });
  if (product) report.merged++;

  const slugBase = slugify(d.title);
  const published = eligibility.eligible;
  const stockTotal = inStock.reduce((s, v) => s + v.stock, 0);

  await db.$transaction(async (tx) => {
    if (!product) {
      product = await tx.product.create({
        data: {
          slug: `${slugBase}-${shortHash(key)}`,
          title: d.title,
          description: d.description,
          brand: d.brand,
          dedupeKey: key,
          imageUrls: d.imageUrls,
          published: false,
          discountPercent: 0,
          category: d.category ? { connectOrCreate: { where: { slug: slugify(d.category) }, create: { slug: slugify(d.category), name: d.category } } } : undefined,
        },
      });
    }
    const listing = await tx.supplierListing.upsert({
      where: { supplierId_externalId: { supplierId, externalId: d.externalId } },
      update: {
        status: published ? "PUBLISHED" : "EXCLUDED",
        costCents: cheapest.costCents,
        shippingCents,
        deliveryDaysMax: maxDays,
        lastCheckedAt: new Date(),
        rawPayload: { reasons: eligibility.eligible ? [] : eligibility.reasons } as Prisma.InputJsonValue,
      },
      create: {
        supplierId,
        productId: product.id,
        externalId: d.externalId,
        status: published ? "PUBLISHED" : "EXCLUDED",
        costCents: cheapest.costCents,
        shippingCents,
        deliveryDaysMax: maxDays,
        lastCheckedAt: new Date(),
        rawPayload: { reasons: eligibility.eligible ? [] : eligibility.reasons } as Prisma.InputJsonValue,
      },
    });

    for (const v of d.variants) {
      const sku = `SM-${supplierId.slice(-4)}-${v.externalVariantId}`.toUpperCase().replace(/[^A-Z0-9-]/g, "");
      const variant = await tx.variant.upsert({
        where: { sku },
        update: { priceCents: retailCents, available: published && v.stock > 0, optionLabel: v.optionLabel },
        create: {
          productId: product.id,
          sku,
          optionLabel: v.optionLabel,
          priceCents: retailCents,
          available: published && v.stock > 0,
        },
      });
      await tx.supplierVariant.upsert({
        where: { listingId_externalVariantId: { listingId: listing.id, externalVariantId: v.externalVariantId } },
        update: { costCents: v.costCents, stock: v.stock },
        create: { listingId: listing.id, variantId: variant.id, externalVariantId: v.externalVariantId, costCents: v.costCents, stock: v.stock },
      });
    }

    // A product is publishable if any of its listings is published.
    const anyPublished = await tx.supplierListing.count({ where: { productId: product.id, status: "PUBLISHED" } });
    await tx.product.update({ where: { id: product.id }, data: { published: anyPublished > 0 } });
  });

  if (published) report.published++;
  else report.excluded++;
  void adapter;
  void stockTotal;
}

export function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
}

function shortHash(s: string): string {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h.toString(36);
}
