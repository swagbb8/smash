import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { sellableProductSql } from "./visibility";

export interface DepartmentCover { slug: string; image: string | null; count: number }

/** A department needs this many sellable products before it gets a chip, menu entry or shop filter: one or two
 *  products look like an empty aisle (toys had 1 on Dec 14). Its products stay findable through search. */
export const MIN_LISTED_DEPARTMENT = 6;
export function isListedDepartment(cover: DepartmentCover | undefined): boolean {
  return (cover?.count ?? 0) >= MIN_LISTED_DEPARTMENT;
}

const TTL_MS = 10 * 60_000;

// True when the product is sold by a real supplier (not the sandbox), so showcase spots prefer real photos.
const REAL = Prisma.sql`EXISTS (
  SELECT 1 FROM "SupplierListing" sl JOIN "Supplier" ss ON ss."id" = sl."supplierId"
  WHERE sl."productId" = p."id" AND sl."status" = 'PUBLISHED' AND ss."kind" <> 'MOCK' AND ss."code" <> 'mock'
)`;
let cache: { at: number; key: string; value: Map<string, DepartmentCover> } | null = null;

/**
 * For each storefront department: how many sellable products it holds (sub-categories included) and the photo of
 * its most popular one. One query; cached per server instance for ten minutes because counts move slowly.
 */
export async function departmentCovers(slugs: readonly string[]): Promise<Map<string, DepartmentCover>> {
  const key = slugs.join(",");
  if (cache && cache.key === key && Date.now() - cache.at < TTL_MS) return cache.value;
  const rows = await db.$queryRaw<{ slug: string; n: number; image: string | null }[]>(Prisma.sql`
    WITH RECURSIVE tree(id, root) AS (
      SELECT c."id", c."slug" FROM "Category" c WHERE c."slug" IN (${Prisma.join([...slugs])})
      UNION
      SELECT ch."id", t.root FROM "Category" ch JOIN tree t ON ch."parentId" = t.id
    ),
    prods AS (
      SELECT t.root, p."id", p."trendScore" AS score, p."imageUrls"[1] AS image, ${REAL} AS is_real
      FROM "Product" p JOIN tree t ON p."categoryId" = t.id
      WHERE ${sellableProductSql()}
    )
    SELECT d.root AS slug, d.n,
      (SELECT pr.image FROM prods pr WHERE pr.root = d.root AND pr.image LIKE 'https://%'
        ORDER BY pr.is_real DESC, pr.score DESC NULLS LAST, pr."id" LIMIT 1) AS image
    FROM (SELECT root, count(*)::int AS n FROM prods GROUP BY root) d`);
  const value = new Map(rows.map((r) => [r.slug, { slug: r.slug, count: r.n, image: r.image }]));
  cache = { at: Date.now(), key, value };
  return value;
}

let showcaseCache: { at: number; limit: number; value: string[] } | null = null;

/** Slugs of the most popular sellable products from real suppliers that have a photo, for the home page showcase. */
export async function showcaseSlugs(limit: number): Promise<string[]> {
  if (showcaseCache && showcaseCache.limit === limit && Date.now() - showcaseCache.at < TTL_MS) return showcaseCache.value;
  const rows = await db.$queryRaw<{ slug: string }[]>(Prisma.sql`
    SELECT p."slug" FROM "Product" p
    WHERE ${sellableProductSql()} AND ${REAL} AND p."imageUrls"[1] LIKE 'https://%'
    ORDER BY p."trendScore" DESC NULLS LAST, p."createdAt" DESC, p."id"
    LIMIT ${limit}`);
  const value = rows.map((r) => r.slug);
  showcaseCache = { at: Date.now(), limit, value };
  return value;
}
