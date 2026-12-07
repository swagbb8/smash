import type { PrismaClient } from "@prisma/client";
import { refreshProductCompliance } from "../compliance/evaluate";
import { seedTaxonomy } from "./seed-taxonomy";
import { keywordCategorySlug, builtinCategorySlug, normaliseCategoryKey, kindForSlug, type IngestibleKind } from "./taxonomy";

export interface ResolvedCategory {
  categoryId: string | null;
  slug: string | null;
  kind: IngestibleKind | null;
  /** MAPPED (owner or built-in), UNMAPPED (in the admin queue) or IGNORED (owner excluded this supplier category). */
  status: "MAPPED" | "UNMAPPED" | "IGNORED";
}

/** Kind of a Category row: its own value, else the nearest ancestor's. */
export async function categoryKind(db: PrismaClient, categoryId: string | null): Promise<IngestibleKind | null> {
  let id = categoryId;
  for (let depth = 0; id && depth < 5; depth++) {
    const c = await db.category.findUnique({ where: { id }, select: { ingestibleKind: true, parentId: true, slug: true } });
    if (!c) return null;
    if (c.ingestibleKind) return c.ingestibleKind as IngestibleKind;
    const builtin = kindForSlug(c.slug);
    if (builtin) return builtin;
    id = c.parentId;
  }
  return null;
}

/**
 * Resolves a supplier category string. Order: owner mapping row, then built-in names/aliases (recorded as a mapping),
 * then the unmapped queue. Each call counts one sighting.
 */
export async function resolveSupplierCategory(
  db: PrismaClient,
  supplierCode: string,
  raw: string | undefined | null,
  sampleTitle?: string,
): Promise<ResolvedCategory> {
  const label = (raw ?? "").trim();
  const sourceKey = normaliseCategoryKey(label) || "(none)";
  const row = await db.categoryMapping.upsert({
    where: { supplierCode_sourceKey: { supplierCode, sourceKey } },
    update: { seenCount: { increment: 1 }, lastSeenAt: new Date() },
    create: { supplierCode, sourceKey, sourceLabel: label || "(no category supplied)", sampleTitle },
    include: { category: true },
  });
  if (row.ignored) return { categoryId: null, slug: null, kind: null, status: "IGNORED" };
  if (row.category) {
    return { categoryId: row.category.id, slug: row.category.slug, kind: await categoryKind(db, row.category.id), status: "MAPPED" };
  }
  const builtin = label ? builtinCategorySlug(label) : null;
  if (builtin) {
    let cat = await db.category.findUnique({ where: { slug: builtin } });
    if (!cat) { await seedTaxonomy(db); cat = await db.category.findUnique({ where: { slug: builtin } }); }
    if (cat) {
      await db.categoryMapping.update({ where: { id: row.id }, data: { categoryId: cat.id, mappedBy: "builtin", mappedAt: new Date() } });
      return { categoryId: cat.id, slug: cat.slug, kind: await categoryKind(db, cat.id), status: "MAPPED" };
    }
  }
  // Keyword guess for non-ingestible departments, recorded as mappedBy "keyword" so the owner can review or change it.
  const guess = keywordCategorySlug(label, sampleTitle);
  if (guess) {
    let cat = await db.category.findUnique({ where: { slug: guess } });
    if (!cat) { await seedTaxonomy(db); cat = await db.category.findUnique({ where: { slug: guess } }); }
    if (cat) {
      await db.categoryMapping.update({ where: { id: row.id }, data: { categoryId: cat.id, mappedBy: "keyword", mappedAt: new Date() } });
      return { categoryId: cat.id, slug: cat.slug, kind: await categoryKind(db, cat.id), status: "MAPPED" };
    }
  }
  return { categoryId: null, slug: null, kind: null, status: "UNMAPPED" };
}

/** Owner action: map a queued supplier category to a taxonomy node, or ignore it. Returns the mapping row. */
export async function setCategoryMapping(
  db: PrismaClient,
  mappingId: string,
  target: { categoryId: string } | { ignore: true },
  actor = "owner",
) {
  const row = await db.categoryMapping.findUniqueOrThrow({ where: { id: mappingId } });
  const data = "ignore" in target
    ? { ignored: true, categoryId: null, mappedBy: actor, mappedAt: new Date() }
    : { ignored: false, categoryId: (await db.category.findUniqueOrThrow({ where: { id: target.categoryId } })).id, mappedBy: actor, mappedAt: new Date() };
  const updated = await db.categoryMapping.update({ where: { id: row.id }, data });
  await db.auditLog.create({ data: { actor, action: "category.map", detail: { supplierCode: row.supplierCode, source: row.sourceLabel, ...("ignore" in target ? { ignored: true } : { categoryId: target.categoryId }) } } });
  // Products already imported under this supplier category get the new category and are re-evaluated.
  let reevaluated = 0;
  if (!("ignore" in target)) {
    const listings = await db.supplierListing.findMany({
      where: { supplier: { code: row.supplierCode }, supplierCategory: { not: null }, product: { categoryId: null } },
      select: { productId: true, supplierCategory: true },
    });
    const ids = new Set(listings.filter((l) => normaliseCategoryKey(l.supplierCategory ?? "") === row.sourceKey || (row.sourceKey === "(none)" && !(l.supplierCategory ?? "").trim())).map((l) => l.productId));
    for (const id of ids) {
      await db.product.update({ where: { id }, data: { categoryId: target.categoryId, ingestibleKind: null } });
      await refreshProductCompliance(db, id);
      reevaluated++;
    }
  }
  return { ...updated, reevaluated };
}

export async function unmappedQueue(db: PrismaClient) {
  return db.categoryMapping.findMany({ where: { categoryId: null, ignored: false }, orderBy: [{ seenCount: "desc" }, { firstSeenAt: "asc" }] });
}
