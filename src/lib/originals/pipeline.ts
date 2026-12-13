// SMASH Originals pipeline: turns the approved SMASH artwork into real print-on-demand products at Printify.
// Every product goes through persisted stages (PLANNED > UPLOADED > CREATED > PUBLISHED > IMPORTED), so an interrupted run
// resumes where it stopped and never creates a second copy. Products are made only while the brand style is approved.
// The supplier prints the logo after each sale; nothing is bought in advance. Selling prices come from the store's normal
// import (real Printify costs plus shipping, fees and margin), never from a guess.
import type { PrismaClient } from "@prisma/client";
import type { PfyCatalogVariant, PrintifyAdapter } from "../supplier/printify/adapter";
import { importFromSupplier } from "../automation/import";
import { printAsset, styleApproved, brandStyle, type Tone } from "./brand";

export type Target = { key: string; label: string; blueprint: RegExp; brand?: RegExp; position: string; scale: number; y: number; art: "wordmark" | "mark"; blurb: string };

export const TARGETS: Target[] = [
  { key: "tee", label: "Tee", blueprint: /^unisex jersey short sleeve tee$/i, brand: /bella/i, position: "front", scale: 0.72, y: 0.24, art: "wordmark", blurb: "Soft, light unisex jersey tee with the SMASH wordmark across the chest." },
  { key: "hoodie", label: "Hoodie", blueprint: /^unisex heavy blend.{0,3} hooded sweatshirt$/i, brand: /gildan/i, position: "front", scale: 0.7, y: 0.3, art: "wordmark", blurb: "Warm heavy-blend hoodie with the SMASH wordmark on the chest." },
  { key: "mug", label: "Mug", blueprint: /^(ceramic mug|mug)[ ,(]*11\s?oz/i, position: "front", scale: 0.8, y: 0.5, art: "wordmark", blurb: "11 oz ceramic mug with the SMASH wordmark. Dishwasher and microwave safe as stated by the maker." },
  { key: "sticker", label: "Sticker", blueprint: /^kiss-cut stickers$/i, position: "front", scale: 0.92, y: 0.5, art: "wordmark", blurb: "Kiss-cut vinyl sticker with the SMASH wordmark." },
  { key: "tote", label: "Tote bag", blueprint: /^cotton canvas tote bag$/i, position: "front", scale: 0.75, y: 0.45, art: "wordmark", blurb: "Sturdy cotton canvas tote with the SMASH wordmark." },
];

const DARK = /black|navy|charcoal|dark|forest|maroon|royal|purple|military|olive|brown|asphalt|midnight|cardinal|burgundy|indigo|graphite|army|kelly|irish green|red|steel blue|denim|vintage black/i;
const LIGHT = /white|natural|ash|sport grey|athletic heather|heather grey|light|pink|yellow|silver|cream|sand|ice|mint|peach|lavender|baby blue|oatmeal|tan|bone|heather dust|citron/i;
const SIZE_ORDER = ["XS", "S", "M", "L", "XL", "2XL", "3XL"];
const COLOR_PREF: Record<string, string[]> = { LIGHT_ON_DARK: ["black", "navy", "dark grey heather", "charcoal", "forest", "maroon"], DARK_ON_LIGHT: ["white", "natural", "athletic heather", "ash", "sport grey", "soft cream"] };
const MAX_VARIANTS = 40;

/** Which logo a product colour needs: white logo on dark goods, dark logo on light goods. Unknown colours are skipped. */
export function toneForColor(color: string | undefined): Tone | null {
  if (!color) return "DARK_ON_LIGHT"; // no colour choice: white mugs, stickers, natural totes
  if (LIGHT.test(color) && !/dark|black|navy/i.test(color)) return "DARK_ON_LIGHT";
  if (DARK.test(color)) return "LIGHT_ON_DARK";
  return null;
}

/** The variants worth offering for one tone: a few popular colours, sizes up to 3XL, at most 40. */
export function pickVariants(variants: PfyCatalogVariant[], tone: Tone): PfyCatalogVariant[] {
  const ofTone = variants.filter((v) => toneForColor(v.options?.color) === tone && (!v.options?.size || SIZE_ORDER.includes(v.options.size.toUpperCase())));
  const colors = [...new Set(ofTone.map((v) => v.options?.color ?? ""))];
  const pref = COLOR_PREF[tone] ?? [];
  const rank = (c: string) => { const i = pref.findIndex((p) => c.toLowerCase() === p); return i < 0 ? 99 : i; };
  const chosen = new Set(colors.sort((a, b) => rank(a) - rank(b)).slice(0, 4));
  return ofTone.filter((v) => chosen.has(v.options?.color ?? "")).slice(0, MAX_VARIANTS);
}

/**
 * Places artwork inside the supplier's print area without stretching it: the scale (artwork width as a share of the area)
 * is reduced until the artwork fits the area's height, and the vertical centre is kept inside the area.
 * Fails if the file has too few pixels for the printed size (it would print blurry).
 */
export function fitPlacement(area: { width: number; height: number }, art: { width: number; height: number }, want: { scale: number; y: number }) {
  const fitHeight = (area.height / area.width) * (art.width / art.height);
  const scale = Math.min(want.scale, fitHeight * 0.92, 1);
  const heightShare = (scale * area.width * (art.height / art.width)) / area.height;
  const y = Math.min(Math.max(want.y, heightShare / 2 + 0.02), 1 - heightShare / 2 - 0.02);
  const printedPx = scale * area.width;
  if (art.width < printedPx * 0.75) throw new Error(`artwork is ${art.width}px wide but prints at about ${Math.round(printedPx)}px; upload a larger file`);
  return { x: 0.5, y: Number(y.toFixed(4)), scale: Number(scale.toFixed(4)), angle: 0 };
}

const chicagoDay = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "America/Chicago" });

export type OriginalsReport = { blocked?: string; planned: number; advanced: number; imported: number; failed: number; notes: string[] };

async function originalsCategory(db: PrismaClient) {
  return db.category.upsert({ where: { slug: "smash-originals" }, update: {}, create: { slug: "smash-originals", name: "SMASH Originals" } });
}

/** Creates jobs for targets not yet made in the current style, within the daily allowance. */
async function plan(db: PrismaClient, pfy: PrintifyAdapter, styleVersion: number, now: Date, report: OriginalsReport) {
  const style = await brandStyle(db);
  const today = chicagoDay(now);
  const recent = await db.originalsJob.findMany({ where: { supplierCode: "printify", createdAt: { gt: new Date(now.getTime() - 36 * 3600_000) } }, select: { createdAt: true } });
  let allowance = style.originalsPerDay - recent.filter((j) => chicagoDay(j.createdAt) === today).length;
  if (allowance <= 0) { report.notes.push("daily allowance for new branded products used"); return; }
  const existing = new Set((await db.originalsJob.findMany({ where: { supplierCode: "printify", styleVersion }, select: { target: true, tone: true } })).map((j) => `${j.target}:${j.tone}`));
  let blueprints: Awaited<ReturnType<PrintifyAdapter["catalogBlueprints"]>> | null = null;
  for (const t of TARGETS) {
    if (allowance <= 0) break;
    if (existing.has(`${t.key}:DARK_ON_LIGHT`) || existing.has(`${t.key}:LIGHT_ON_DARK`)) continue;
    blueprints ??= await pfy.catalogBlueprints();
    const bp = blueprints.find((b) => t.blueprint.test(b.title.trim()) && (!t.brand || t.brand.test(b.brand ?? "")));
    if (!bp) { report.notes.push(`${t.label}: no matching Printify blueprint`); continue; }
    // Provider: US-based first (faster delivery), then the cheapest documented US shipping.
    const providers = (await pfy.catalogProviders(bp.id)).slice(0, 8);
    let best: { id: number; us: boolean; ship: number } | null = null;
    for (const p of providers) {
      const [info, ship] = await Promise.all([pfy.catalogProvider(p.id).catch(() => null), pfy.catalogUsShippingCents(bp.id, p.id).catch(() => null)]);
      if (ship == null) continue;
      const cand = { id: p.id, us: info?.location?.country === "US", ship };
      if (!best || (cand.us && !best.us) || (cand.us === best.us && cand.ship < best.ship)) best = cand;
    }
    if (!best) { report.notes.push(`${t.label}: no provider ships to the US`); continue; }
    const variants = await pfy.catalogVariants(bp.id, best.id);
    for (const tone of ["LIGHT_ON_DARK", "DARK_ON_LIGHT"] as Tone[]) {
      if (allowance <= 0) break;
      const vs = pickVariants(variants, tone);
      const art = await printAsset(db, t.art, tone);
      if (!vs.length || !art) continue;
      const colors = [...new Set(vs.map((v) => v.options?.color).filter(Boolean))];
      const title = `SMASH ${t.label}${colors.length ? ` (${colors.slice(0, 3).join(", ")})` : ""}`;
      await db.originalsJob.create({ data: { supplierCode: "printify", target: t.key, styleVersion, blueprintId: bp.id, providerId: best.id, tone, assetSha: art.sha256, title } });
      report.planned++; allowance--;
    }
  }
}

/** Moves one job forward by one stage. */
async function advance(db: PrismaClient, pfy: PrintifyAdapter, jobId: string, report: OriginalsReport) {
  const job = await db.originalsJob.findUniqueOrThrow({ where: { id: jobId } });
  const t = TARGETS.find((x) => x.key === job.target);
  if (!t) throw new Error(`unknown target ${job.target}`);
  const asset = await db.brandAsset.findUniqueOrThrow({ where: { sha256: job.assetSha } });
  const refs = (asset.supplierRefs ?? {}) as Record<string, string>;
  switch (job.stage) {
    case "PLANNED": {
      if (!refs.printify) {
        const up = await pfy.uploadImage(`smash-${asset.key}-${asset.tone.toLowerCase()}-v${asset.version}.png`, Buffer.from(asset.bytes));
        await db.brandAsset.update({ where: { id: asset.id }, data: { supplierRefs: { ...refs, printify: up.id } } });
      }
      await db.originalsJob.update({ where: { id: job.id }, data: { stage: "UPLOADED" } });
      return;
    }
    case "UPLOADED": {
      const tag = `smash-job-${job.id}`;
      let id = await pfy.findShopProductByTag(tag); // created before an interruption: reuse, never duplicate
      if (!id) {
        const vs = pickVariants(await pfy.catalogVariants(job.blueprintId, job.providerId), job.tone as Tone);
        if (!vs.length) throw new Error("no variants of this colour group are in stock");
        const area = vs[0].placeholders?.find((p) => p.position === t.position) ?? vs[0].placeholders?.[0];
        if (!area) throw new Error("the supplier did not report a print area");
        const place = fitPlacement(area, { width: asset.widthPx, height: asset.heightPx }, { scale: t.scale, y: t.y });
        const created = await pfy.createShopProduct({
          title: job.title,
          description: `${t.blurb} Printed on demand for SMASH Originals and shipped directly to you.`,
          tags: ["smash-originals", tag, t.key],
          blueprint_id: job.blueprintId,
          print_provider_id: job.providerId,
          // Printify needs a price on each variant; the store sets its own selling price from the real costs at import.
          variants: vs.map((v) => ({ id: v.id, price: 3999, is_enabled: true })),
          print_areas: [{ variant_ids: vs.map((v) => v.id), placeholders: [{ position: area.position, images: [{ id: refs.printify, ...place }] }] }],
        });
        id = created.id;
      }
      await db.originalsJob.update({ where: { id: job.id }, data: { stage: "CREATED", externalProductId: id } });
      return;
    }
    case "CREATED": {
      await pfy.publishProduct(job.externalProductId!);
      await db.originalsJob.update({ where: { id: job.id }, data: { stage: "PUBLISHED" } });
      return;
    }
    case "PUBLISHED": {
      await importFromSupplier(db, pfy, { pageSize: 50, resume: false });
      const supplier = await db.supplier.findUnique({ where: { code: "printify" } });
      const listing = supplier ? await db.supplierListing.findUnique({ where: { supplierId_externalId: { supplierId: supplier.id, externalId: job.externalProductId! } }, include: { product: true } }) : null;
      if (!listing) throw new Error("the product is not in the store yet (Printify may still be rendering mockups)");
      const cat = await originalsCategory(db);
      await db.product.update({ where: { id: listing.productId }, data: { categoryId: cat.id, brand: "SMASH" } });
      await pfy.publishingSucceeded(job.externalProductId!, { id: listing.productId, handle: `/product/${listing.product.slug}` });
      await db.originalsJob.update({ where: { id: job.id }, data: { stage: "IMPORTED", productId: listing.productId } });
      report.imported++;
      return;
    }
  }
}

/** One pass: plan new products (if allowed), then move every unfinished job forward as far as it goes. */
export async function runOriginals(db: PrismaClient, pfy: PrintifyAdapter, opts: { now?: Date; maxSteps?: number } = {}): Promise<OriginalsReport> {
  const report: OriginalsReport = { planned: 0, advanced: 0, imported: 0, failed: 0, notes: [] };
  const style = await styleApproved(db);
  if (!style.ok) return { ...report, blocked: "The SMASH brand style is not approved yet (Admin, Branding)." };
  await plan(db, pfy, style.version, opts.now ?? new Date(), report);
  let steps = opts.maxSteps ?? 40;
  const jobs = await db.originalsJob.findMany({ where: { supplierCode: "printify", stage: { in: ["PLANNED", "UPLOADED", "CREATED", "PUBLISHED"] } }, orderBy: { createdAt: "asc" } });
  for (const j of jobs) {
    for (let i = 0; i < 4 && steps > 0; i++, steps--) {
      const before = (await db.originalsJob.findUniqueOrThrow({ where: { id: j.id } })).stage;
      if (before === "IMPORTED" || before === "FAILED") break;
      try {
        await advance(db, pfy, j.id, report);
        report.advanced++;
      } catch (e) {
        const msg = (e as Error).message.slice(0, 300);
        const u = await db.originalsJob.update({ where: { id: j.id }, data: { attempts: { increment: 1 }, lastError: msg } });
        if (u.attempts >= 3) { await db.originalsJob.update({ where: { id: j.id }, data: { stage: "FAILED" } }); report.failed++; }
        report.notes.push(`${j.title}: ${msg}`);
        break;
      }
    }
  }
  return report;
}
