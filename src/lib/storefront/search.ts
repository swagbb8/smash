import { Prisma } from "@prisma/client";
import { db } from "../db";
import { sellableProductSql, sellableProductWhere } from "./visibility";

export type SortKey = "trending" | "price-asc" | "price-desc" | "newest" | "discount";

export interface ProductQuery {
  q?: string;
  /** Category slug. The category and all of its descendant categories are included. */
  category?: string;
  /** Cents, inclusive. Matches products with at least one variant in range. */
  minPrice?: number;
  /** Cents, inclusive. */
  maxPrice?: number;
  sort?: SortKey;
  page?: number;
  /** Clamped to 1..48. */
  pageSize?: number;
}

export const MAX_PAGE_SIZE = 48;
const DEFAULT_PAGE_SIZE = 24;
const MAX_QUERY_CHARS = 80;
const MAX_QUERY_TERMS = 8;

/**
 * Free text to a prefix tsquery: "coffee mug" becomes "coffee:* & mug:*". Only letters and digits survive the
 * split, so no tsquery operator can be injected from user input. Null when nothing searchable is left.
 */
export function toPrefixTsQuery(text: string): string | null {
  const terms = text
    .trim()
    .slice(0, MAX_QUERY_CHARS)
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .slice(0, MAX_QUERY_TERMS);
  return terms.length ? terms.map((t) => `${t}:*`).join(" & ") : null;
}

function intInRange(v: number | undefined, fallback: number, min: number, max: number): number {
  if (v === undefined || !Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(v)));
}

/**
 * Paged product query, one page per request. Text search uses the Product.searchVector GIN index
 * (see migration 20261207100000_fulltext_search) and orders by ts_rank. Without q, ordering uses indexed columns.
 *
 * Ordering with q: relevance first when sort is unset or "trending"; an explicit sort (newest, discount, price)
 * comes first and relevance breaks ties.
 *
 * Both the id page and the count run in SQL with sellableProductSql(). The rows are then loaded through
 * Prisma with sellableProductWhere() as well, so the storefront rule is checked on both sides.
 */
export async function queryProducts(p: ProductQuery) {
  const pageSize = intInRange(p.pageSize, DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE);
  const page = intInRange(p.page, 1, 1, Number.MAX_SAFE_INTEGER);

  // undefined: no text filter. null: text given but nothing searchable in it, so nothing matches.
  const text = p.q?.trim() ? toPrefixTsQuery(p.q) : undefined;
  const conds: Prisma.Sql[] = [sellableProductSql()];
  if (text === null) conds.push(Prisma.sql`FALSE`);
  if (typeof text === "string") conds.push(Prisma.sql`p."searchVector" @@ to_tsquery('simple', ${text})`);
  if (p.category) {
    conds.push(Prisma.sql`p."categoryId" IN (
      WITH RECURSIVE tree(id) AS (
        SELECT c."id" FROM "Category" c WHERE c."slug" = ${p.category}
        UNION
        SELECT ch."id" FROM "Category" ch JOIN tree t ON ch."parentId" = t.id
      ) SELECT id FROM tree)`);
  }
  const minCents = p.minPrice !== undefined && Number.isFinite(p.minPrice) ? Math.round(p.minPrice) : undefined;
  const maxCents = p.maxPrice !== undefined && Number.isFinite(p.maxPrice) ? Math.round(p.maxPrice) : undefined;
  if (minCents !== undefined || maxCents !== undefined) {
    conds.push(Prisma.sql`EXISTS (
      SELECT 1 FROM "Variant" v WHERE v."productId" = p."id"
      ${minCents !== undefined ? Prisma.sql`AND v."priceCents" >= ${minCents}` : Prisma.empty}
      ${maxCents !== undefined ? Prisma.sql`AND v."priceCents" <= ${maxCents}` : Prisma.empty}
    )`);
  }
  const whereSql = Prisma.join(conds.map((c) => Prisma.sql`(${c})`), " AND ");

  const rank = Prisma.sql`ts_rank(p."searchVector", to_tsquery('simple', ${text ?? ""}))`;
  const minVariantPrice = Prisma.sql`(SELECT MIN(v."priceCents") FROM "Variant" v WHERE v."productId" = p."id")`;
  const relevanceFirst = typeof text === "string" && (!p.sort || p.sort === "trending");
  const primary =
    p.sort === "newest" ? Prisma.sql`p."createdAt" DESC`
    : p.sort === "discount" ? Prisma.sql`p."discountPercent" DESC`
    : p.sort === "price-asc" ? Prisma.sql`${minVariantPrice} ASC NULLS LAST`
    : p.sort === "price-desc" ? Prisma.sql`${minVariantPrice} DESC NULLS LAST`
    : Prisma.sql`p."trendScore" DESC`;
  const orderKeys: Prisma.Sql[] = [];
  if (relevanceFirst) orderKeys.push(Prisma.sql`${rank} DESC`);
  orderKeys.push(primary);
  if (typeof text === "string" && !relevanceFirst) orderKeys.push(Prisma.sql`${rank} DESC`);
  orderKeys.push(Prisma.sql`p."id" ASC`);

  const [countRow] = await db.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM "Product" p WHERE ${whereSql}`);
  const total = countRow?.n ?? 0;
  const offset = (page - 1) * pageSize;

  // Past the last page there is nothing to load. Skipping the query avoids a huge OFFSET.
  let ids: string[] = [];
  if (offset < total) {
    const idRows = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT p."id" FROM "Product" p WHERE ${whereSql}
      ORDER BY ${Prisma.join(orderKeys, ", ")}
      LIMIT ${pageSize} OFFSET ${offset}`);
    ids = idRows.map((r) => r.id);
  }

  const rows = ids.length
    ? await db.product.findMany({
        where: { AND: [sellableProductWhere(), { id: { in: ids } }] },
        select: {
          id: true, slug: true, title: true, brand: true, imageUrls: true,
          variants: { select: { priceCents: true, compareAtCents: true }, orderBy: { priceCents: "asc" }, take: 1 },
          reviews: { where: { published: true }, select: { rating: true } },
        },
      })
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const shaped = ids.flatMap((id) => {
    const i = byId.get(id);
    if (!i) return [];
    const ratings = i.reviews.map((r) => r.rating);
    return [{
      id: i.id, slug: i.slug, title: i.title, brand: i.brand, image: i.imageUrls[0],
      priceCents: i.variants[0]?.priceCents ?? 0,
      compareAtCents: i.variants[0]?.compareAtCents ?? null,
      rating: ratings.length ? ratings.reduce((a, b) => a + b, 0) / ratings.length : null,
      reviewCount: ratings.length,
    }];
  });
  return { items: shaped, total, page, pageSize, pages: Math.ceil(total / pageSize) };
}
