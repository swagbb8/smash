import type { Prisma, PrismaClient } from "@prisma/client";
import type { SupplierAdapter, SupplierProductDetail } from "../supplier/types";
import { estimateNetProfitCents, guardedRetailCents } from "../commerce/pricing";
import { dedupeKey, evaluateEligibility } from "../commerce/catalog-rules";
import { cleanProductTitle, isUselessTitle } from "../catalog/title";
import { getPricingPolicy, type PricingPolicy } from "../commerce/policy";
import { resolveSupplierCategory } from "../catalog/category-mapping";
import { attributesFromSupplier, normaliseBrandKey } from "../compliance/attributes";
import { refreshProductCompliance } from "../compliance/evaluate";
import { RateBudgetError } from "./rate";
import { getAutomationSettings } from "./limits";
import { raiseAlert } from "./alerts";
import { startOfOwnerDay } from "./time";

export { DEFAULT_POLICY, type PricingPolicy } from "../commerce/policy";

export interface ImportReport {
  supplier: string;
  scanned: number;
  published: number;
  excluded: number;
  merged: number;
  held: number; // imported but held or blocked by compliance; never sellable until cleared
  errors: { externalId?: string; message: string }[];
  /** Set when resuming from a stored cursor: the page each keyword started from. */
  resumedFrom?: Record<string, number>;
  /** Products skipped because they were checked recently (saves supplier API points). */
  skippedRecent?: number;
  /** True when every keyword finished its pass (or is waiting out the rescan interval). */
  complete?: boolean;
  /** Catalogue size, only when the supplier API reports one. */
  reportedTotal?: number;
}

/** After a full pass over a supplier's catalogue, discovery waits this long before starting another pass. */
export const DEFAULT_RESCAN_AFTER_MS = 7 * 24 * 3_600_000;

/**
 * Imports products from one supplier. Errors are caught per product, so one bad item
 * or an unreachable supplier never breaks the rest of the site.
 */
export interface ImportOptions {
    keywords?: string[]; pagesPerKeyword?: number; /** Pages to read per keyword in this run, counted from its resume cursor. */ pagesPerVisit?: number; /** Stop importing new pages once the database is this big (Neon Free suspends the database at its storage cap). */ maxDatabaseBytes?: number; /** Skip products whose listing was checked within this many ms; stock sync keeps them fresh. */ skipCheckedWithinMs?: number; pageSize?: number; policy?: PricingPolicy; deadline?: number;
    // keyword-search walk (automation): resume from DiscoveryCursor rows
    resume?: boolean; rescanAfterMs?: number; maxPages?: number;
    // catalogue walk (adapters with listCatalogPage): cursor stored on the supplier row
    startCursor?: string | null; onCursor?: (next: string | null) => Promise<void>;
}

/** Thrown when the owner's daily new-product limit is used up. The import stops without moving its cursor. */
export class NewProductLimitError extends Error {
  constructor(limit: number) {
    super(`daily new-product limit reached (${limit} per day)`);
    this.name = "NewProductLimitError";
  }
}

interface ImportCtx { newProductsLeft: number | null; limit: number }
const stopsImport = (e: unknown) => e instanceof RateBudgetError || e instanceof NewProductLimitError;

/**
 * Imports products from one supplier. Every caller (worker, cron, admin buttons, connection center) goes through
 * here, so the rules apply everywhere: a suspended supplier is not imported, the owner's daily new-product limit
 * is enforced (sandbox MOCK suppliers excepted), and progress is recorded for the import ETA.
 */
const FREIGHT_CACHE = new Map<string, { costCents: number; maxDays?: number; at: number }>();
const FREIGHT_CACHE_MS = 6 * 3600_000;
/** Test hook: forget cached freight quotes. */
export function clearFreightCache() { FREIGHT_CACHE.clear(); }

export async function importFromSupplier(db: PrismaClient, adapter: SupplierAdapter, opts: ImportOptions = {}): Promise<ImportReport> {
  const row = await db.supplier.findUnique({ where: { code: adapter.code }, include: { reliability: true } });
  if (row?.reliability?.suspendedAt) {
    return { supplier: adapter.code, scanned: 0, published: 0, excluded: 0, merged: 0, held: 0, complete: false, errors: [{ message: `supplier suspended (${row.reliability.suspendedReason ?? "low reliability"}); not imported` }] };
  }
  let ctx: ImportCtx = { newProductsLeft: null, limit: 0 };
  if (row?.kind !== "MOCK" && adapter.code !== "mock") {
    const settings = await getAutomationSettings(db);
    const createdToday = await db.product.count({ where: { createdAt: { gte: startOfOwnerDay() } } });
    ctx = { newProductsLeft: Math.max(0, settings.maxNewProductsPerDay - createdToday), limit: settings.maxNewProductsPerDay };
  }
  const started = Date.now();
  const report = await importInner(db, adapter, opts, ctx);
  if (report.errors.some((e) => e.message.startsWith("daily new-product limit"))) {
    await raiseAlert(db, { kind: "limit.reached", severity: "warning", dedupeKey: "limit.reached:new-products", subject: "Limit reached: new products per day", message: `Discovery paused for today: ${ctx.limit} new products were imported today (owner limit). It continues tomorrow from the saved cursor, or raise the limit on the Automation page.` });
  }
  await recordImportProgress(db, adapter, report, Date.now() - started).catch(() => {});
  return report;
}

/** Adds this run's products and time to the supplier's current pass, for the products-per-minute rate and ETA. */
async function recordImportProgress(db: PrismaClient, adapter: SupplierAdapter, report: ImportReport, ms: number) {
  const prev = await db.importProgress.findUnique({ where: { supplier: adapter.code } });
  if (report.scanned === 0 && (prev?.passScanned ?? 0) === 0) return; // nothing read in this pass yet
  const now = new Date();
  let total: number | null | undefined = report.reportedTotal;
  if (total == null && adapter.reportedTotal) total = await adapter.reportedTotal().catch(() => null);
  const passScanned = (prev?.passScanned ?? 0) + report.scanned;
  const passActiveMs = (prev?.passActiveMs ?? 0) + ms;
  const base = { lastRunAt: now, lastRunScanned: report.scanned, lastRunMs: ms, ...(total != null ? { totalReported: total } : {}) };
  if (report.complete) {
    const rate = passActiveMs > 0 ? passScanned / (passActiveMs / 60_000) : null;
    const data = { ...base, passStartedAt: null, passScanned: 0, passActiveMs: 0, lastPassRatePerMin: rate, lastPassCompletedAt: now };
    await db.importProgress.upsert({ where: { supplier: adapter.code }, update: data, create: { supplier: adapter.code, ...data } });
  } else {
    const data = { ...base, passStartedAt: prev?.passStartedAt ?? now, passScanned, passActiveMs };
    await db.importProgress.upsert({ where: { supplier: adapter.code }, update: data, create: { supplier: adapter.code, ...data } });
  }
}

async function importInner(db: PrismaClient, adapter: SupplierAdapter, opts: ImportOptions, ctx: ImportCtx): Promise<ImportReport> {
  const policy = opts.policy ?? (await getPricingPolicy(db));
  const report: ImportReport = { supplier: adapter.code, scanned: 0, published: 0, excluded: 0, merged: 0, held: 0, errors: [] };
  const supplier = await db.supplier.upsert({
    where: { code: adapter.code },
    update: {},
    create: { code: adapter.code, name: adapter.name, enabled: true },
  });

  // Cursor-based walk (adapters that expose listCatalogPage): uncapped, full detail per page, resumable.
  if (adapter.listCatalogPage && !opts.keywords?.length) {
    report.complete = false;
    // Callers that pass nothing (the worker cycle) still resume: the cursor lives on the supplier row.
    let cursor = opts.startCursor !== undefined ? opts.startCursor : supplier.importCursor;
    // A finished pass (cursor null, stamped recently) is not rescanned until rescanAfterMs has passed.
    if (opts.resume && opts.startCursor === undefined && cursor === null && supplier.importCursorAt
      && Date.now() - supplier.importCursorAt.getTime() < (opts.rescanAfterMs ?? DEFAULT_RESCAN_AFTER_MS)) {
      return report;
    }
    let pagesThisRun = 0;
    const persist = opts.onCursor ?? (async (next: string | null) => { await db.supplier.update({ where: { id: supplier.id }, data: { importCursor: next, importCursorAt: new Date() } }); });
    for (;;) {
      if ((opts.deadline && Date.now() > opts.deadline) || (opts.maxPages && pagesThisRun >= opts.maxPages)) {
        report.errors.push({ message: "time budget reached; the next run continues the import" });
        return report;
      }
      let page;
      try {
        page = await adapter.listCatalogPage(cursor, opts.pageSize ?? 50);
      } catch (e) {
        report.errors.push({ message: `catalogue page failed: ${(e as Error).message}; the next run resumes from the saved cursor` });
        return report; // cursor is kept
      }
      if (page.total != null) report.reportedTotal = page.total;
      for (const d of page.items) {
        report.scanned++;
        try { await upsertDetail(db, adapter, supplier.id, d, policy, report, ctx); } catch (e) {
          if (stopsImport(e)) {
            // Budget or daily limit: stop without saving the cursor, so this page is read again next run.
            report.errors.push({ message: `${(e as Error).message}; the next run resumes from the saved cursor` });
            return report;
          }
          report.errors.push({ externalId: d.externalId, message: (e as Error).message });
        }
      }
      pagesThisRun++;
      cursor = page.nextCursor;
      await persist(cursor);
      if (cursor === null) { report.complete = true; return report; }
    }
  }

  const keywords = opts.keywords?.length ? opts.keywords : [""];
  let pagesThisRun = 0;
  report.complete = true;
  for (const keyword of keywords) {
    if (opts.maxDatabaseBytes) {
      const [{ size }] = await db.$queryRaw<{ size: bigint }[]>`SELECT pg_database_size(current_database()) AS size`;
      if (Number(size) > opts.maxDatabaseBytes) {
        report.errors.push({ message: `database storage cap reached (${Math.round(Number(size) / 1048576)} MB); importing paused so the store stays online` });
        report.complete = false;
        return report;
      }
    }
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
    const lastPage = opts.pagesPerVisit ? startPage + opts.pagesPerVisit - 1 : (opts.pagesPerKeyword ?? Number.MAX_SAFE_INTEGER);
    for (let page = startPage; page <= lastPage; page++) {
      if ((opts.deadline && Date.now() > opts.deadline) || (opts.maxPages && pagesThisRun >= opts.maxPages)) {
        report.errors.push({ message: "time budget reached; the next run continues the import" });
        report.complete = false;
        return report;
      }
      pagesThisRun++;
      let summaries;
      try {
        // A keyword of the form "category:<supplier category id>" walks that supplier category instead of a text search.
        const cat = keyword.startsWith("category:") ? keyword.slice("category:".length) : null;
        summaries = await adapter.searchProducts(cat ? { categoryId: cat, page, pageSize: opts.pageSize ?? 50 } : { keyword: keyword || undefined, page, pageSize: opts.pageSize ?? 50 });
      } catch (e) {
        report.errors.push({ message: `search failed: ${(e as Error).message}` });
        report.complete = false;
        break; // this supplier/keyword is unavailable; the cursor stays on this page for the next run
      }
      if (summaries.length === 0) {
        if (cursor) await db.discoveryCursor.update({ where: { id: cursor.id }, data: { completedAt: new Date(), passes: { increment: 1 } } });
        break;
      }
      const recent = opts.skipCheckedWithinMs
        ? new Set((await db.supplierListing.findMany({
            where: { supplierId: supplier.id, externalId: { in: summaries.map((x) => x.externalId) }, lastCheckedAt: { gt: new Date(Date.now() - opts.skipCheckedWithinMs) } },
            select: { externalId: true },
          })).map((l) => l.externalId))
        : new Set<string>();
      for (const s of summaries) {
        report.scanned++;
        if (recent.has(s.externalId)) { report.skippedRecent = (report.skippedRecent ?? 0) + 1; continue; }
        try {
          const detail = await adapter.getProduct(s.externalId);
          if (!detail) continue;
          await upsertDetail(db, adapter, supplier.id, detail, policy, report, ctx);
        } catch (e) {
          if (stopsImport(e)) {
            // Out of supplier budget or over the daily limit: stop without moving the cursor, so this page is read again next run.
            report.errors.push({ message: `${(e as Error).message}; the next run continues from page ${page}` });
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
  ctx: ImportCtx = { newProductsLeft: null, limit: 0 },
) {
  const malformed = malformedReason(d);
  if (malformed) {
    // Supplier data that cannot be priced safely never reaches the catalogue (NaN would slip past every price rule).
    report.excluded++;
    report.errors.push({ externalId: typeof d?.externalId === "string" ? d.externalId : undefined, message: `malformed supplier data: ${malformed}` });
    return;
  }
  // A title with no real words ("12") tells a shopper nothing; skip it rather than list it.
  if (isUselessTitle(cleanProductTitle(d.title))) {
    report.excluded++;
    return;
  }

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
    // Freight for parcel suppliers depends on weight, so a quote is reused for the same supplier and 50 g weight band
    // for 6 hours. That halves the API calls per product (CJ's daily allowance is counted per call).
    const band = cheapest.weightGrams && cheapest.weightGrams > 0 ? Math.ceil(cheapest.weightGrams / 50) : null;
    // Only for suppliers that declare their parcel freight is priced by weight alone (CJ).
    const byWeight = (adapter as { freightPricedByWeight?: boolean }).freightPricedByWeight === true;
    const cacheKey = byWeight && band !== null ? `${adapter.code}:${band}` : null;
    const cached = cacheKey ? FREIGHT_CACHE.get(cacheKey) : undefined;
    if (cached && Date.now() - cached.at < FREIGHT_CACHE_MS) {
      shippingCents = cached.costCents;
      maxDays = cached.maxDays;
    } else {
      const quotes = await adapter.getFreight({
        destinationCountry: "US",
        items: [{ externalVariantId: cheapest.externalVariantId, quantity: 1 }],
      });
      const q = quotes.sort((a, b) => a.costCents - b.costCents)[0];
      if (q) {
        shippingCents = q.costCents;
        maxDays = q.maxDays;
        if (cacheKey) FREIGHT_CACHE.set(cacheKey, { costCents: q.costCents, maxDays: q.maxDays, at: Date.now() });
      }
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
  const isFresh = !product;
  if (product) report.merged++;
  else if (ctx.newProductsLeft !== null) {
    if (ctx.newProductsLeft <= 0) throw new NewProductLimitError(ctx.limit);
    ctx.newProductsLeft--;
  }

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
          title: cleanProductTitle(d.title),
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
        update: { priceCents: retailCents, available: published && v.stock > 0, optionLabel: v.optionLabel, ...(v.weightGrams && v.weightGrams > 0 ? { weightGrams: Math.round(v.weightGrams) } : {}) },
        create: {
          productId: product.id,
          sku,
          optionLabel: v.optionLabel,
          priceCents: retailCents,
          available: published && v.stock > 0,
          weightGrams: v.weightGrams && v.weightGrams > 0 ? Math.round(v.weightGrams) : null,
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
  }, { timeout: 60_000, maxWait: 15_000 }); // products with dozens of options need more than the 5 s default over a remote database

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

const MAX_TITLE_CHARS = 300;
const MAX_DESCRIPTION_CHARS = 20_000;

/** Null when the detail is usable; otherwise a short reason. Checks types and ranges, not business rules. */
export function malformedReason(d: SupplierProductDetail): string | null {
  if (!d || typeof d !== "object") return "not an object";
  if (typeof d.externalId !== "string" || !d.externalId.trim()) return "missing externalId";
  if (typeof d.title !== "string" || !d.title.trim()) return "missing title";
  if (d.title.length > MAX_TITLE_CHARS) return `title longer than ${MAX_TITLE_CHARS} characters`;
  if (d.description !== undefined && d.description !== null && (typeof d.description !== "string" || d.description.length > MAX_DESCRIPTION_CHARS)) return "description is not text or too long";
  if (!Array.isArray(d.imageUrls) || d.imageUrls.some((u) => typeof u !== "string")) return "imageUrls is not a list of strings";
  if (!Array.isArray(d.variants)) return "variants is not a list";
  for (const v of d.variants) {
    if (!v || typeof v.externalVariantId !== "string" || !v.externalVariantId) return "variant without externalVariantId";
    if (!Number.isSafeInteger(v.costCents) || v.costCents <= 0) return `variant ${v.externalVariantId}: cost is not a positive whole number of cents`;
    if (!Number.isSafeInteger(v.stock) || v.stock < 0) return `variant ${v.externalVariantId}: stock is not a whole number >= 0`;
    if (typeof v.optionLabel !== "string") return `variant ${v.externalVariantId}: optionLabel is not text`;
  }
  return null;
}
