import type { Prisma, PrismaClient } from "@prisma/client";
import type { SupplierAdapter, SupplierProductDetail } from "../supplier/types";
import { estimateNetProfitCents, guardedRetailCents } from "../commerce/pricing";
import { dedupeKey, evaluateEligibility } from "../commerce/catalog-rules";
import { getPricingPolicy, type PricingPolicy } from "../commerce/policy";
import { resolveSupplierCategory } from "../catalog/category-mapping";
import { attributesFromSupplier, normaliseBrandKey } from "../compliance/attributes";
import { refreshProductCompliance } from "../compliance/evaluate";

export { DEFAULT_POLICY, type PricingPolicy } from "../commerce/policy";

export interface ImportReport {
  supplier: string;
  scanned: number;
  published: number;
  excluded: number;
  merged: number;
  held: number; // imported but held or blocked by compliance; never sellable until cleared
  errors: { externalId?: string; message: string }[];
}

/**
 * Imports products from one supplier. Errors are caught per product, so one bad item
 * or an unreachable supplier never breaks the rest of the site.
 */
export async function importFromSupplier(
  db: PrismaClient,
  adapter: SupplierAdapter,
  opts: { keywords?: string[]; pagesPerKeyword?: number; pageSize?: number; policy?: PricingPolicy; deadline?: number } = {},
): Promise<ImportReport> {
  const policy = opts.policy ?? (await getPricingPolicy(db));
  const report: ImportReport = { supplier: adapter.code, scanned: 0, published: 0, excluded: 0, merged: 0, held: 0, errors: [] };
  const supplier = await db.supplier.upsert({
    where: { code: adapter.code },
    update: {},
    create: { code: adapter.code, name: adapter.name, enabled: true },
  });

  const keywords = opts.keywords?.length ? opts.keywords : [""];
  for (const keyword of keywords) {
    // No product cap: pages are read until the supplier returns an empty page or the time budget ends.
    // Re-running is safe: dedupeKey merges existing products, so a stopped run resumes by re-reading.
    for (let page = 1; page <= (opts.pagesPerKeyword ?? Number.MAX_SAFE_INTEGER); page++) {
      if (opts.deadline && Date.now() > opts.deadline) {
        report.errors.push({ message: "time budget reached; the next run continues the import" });
        return report;
      }
      let summaries;
      try {
        summaries = await adapter.searchProducts({ keyword: keyword || undefined, page, pageSize: opts.pageSize ?? 50 });
      } catch (e) {
        report.errors.push({ message: `search failed: ${(e as Error).message}` });
        break; // this supplier/keyword is unavailable; move on
      }
      if (summaries.length === 0) break;
      for (const s of summaries) {
        report.scanned++;
        try {
          const detail = await adapter.getProduct(s.externalId);
          if (!detail) continue;
          await upsertDetail(db, adapter, supplier.id, detail, policy, report);
        } catch (e) {
          report.errors.push({ externalId: s.externalId, message: (e as Error).message });
        }
      }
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
  } catch {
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
  const isFresh = !product;
  if (product) report.merged++;

  const resolved = await resolveSupplierCategory(db, adapter.code, d.category, d.title);
  const slugBase = slugify(d.title);
  const published = eligibility.eligible;
  const stockTotal = inStock.reduce((s, v) => s + v.stock, 0);

  const payload = { reasons: eligibility.eligible ? [] : eligibility.reasons, restricted: !!d.restricted, recalled: !!d.recalled } as Prisma.InputJsonValue;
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
          categoryId: resolved.categoryId,
          brandKey: normaliseBrandKey(d.brand),
          // Held until the compliance evaluation below has run, so a new product is never briefly sellable.
          complianceStatus: "HELD",
          ...attributesFromSupplier(d.compliance, d.originCountry),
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
        supplierCategory: d.category ?? null,
        rawPayload: payload,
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
        supplierCategory: d.category ?? null,
        rawPayload: payload,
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

    // Merging into an existing product: fill only fields that are still empty, never overwrite owner edits.
    if (!isFresh) {
      const attrs = attributesFromSupplier(d.compliance, d.originCountry) as Record<string, unknown>;
      const cur = product as unknown as Record<string, unknown>;
      const fill: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(attrs)) {
        const have = cur[k];
        if (have === null || have === undefined || (Array.isArray(have) && have.length === 0) || have === false) fill[k] = v;
      }
      if (!product.brandKey && d.brand) fill.brandKey = normaliseBrandKey(d.brand);
      if (Object.keys(fill).length) await tx.product.update({ where: { id: product.id }, data: fill });
    }
    // A product is publishable if any of its listings is published.
    const anyPublished = await tx.supplierListing.count({ where: { productId: product.id, status: "PUBLISHED" } });
    await tx.product.update({ where: { id: product.id }, data: { published: anyPublished > 0 } });
  });

  // Compliance gate: decides sellability from the stored product. A held or blocked product is never sellable.
  const gate = await refreshProductCompliance(db, product!.id, { supplierRestricted: d.restricted, supplierRecalled: d.recalled });
  if (gate.status !== "CLEARED") report.held++;

  if (published && gate.status === "CLEARED") report.published++;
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
