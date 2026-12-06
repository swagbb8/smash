import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { sellableProductWhere } from "./visibility";

export type SortKey = "trending" | "price-asc" | "price-desc" | "newest" | "discount";

export interface ProductQuery {
  q?: string;
  category?: string;
  minPrice?: number;
  maxPrice?: number;
  sort?: SortKey;
  page?: number;
  pageSize?: number;
}

/**
 * Paged product query. Only one page is loaded per request, so catalogue size (100k to 1M+ rows)
 * does not change what is pulled into memory. Ordering uses indexed columns.
 * Full-text search (tsvector + GIN index) is the next step before 1M rows; see README.
 */
export async function queryProducts(p: ProductQuery) {
  const pageSize = Math.min(48, p.pageSize ?? 24);
  const page = Math.max(1, p.page ?? 1);
  const where: Prisma.ProductWhereInput = sellableProductWhere();
  if (p.q?.trim()) {
    const term = p.q.trim().slice(0, 80);
    where.OR = [
      { title: { contains: term, mode: "insensitive" } },
      { brand: { contains: term, mode: "insensitive" } },
    ];
  }
  if (p.category) where.category = { slug: p.category };
  if (p.minPrice !== undefined || p.maxPrice !== undefined) {
    where.variants = { some: { priceCents: { gte: p.minPrice, lte: p.maxPrice } } };
  }
  const orderBy: Prisma.ProductOrderByWithRelationInput[] =
    p.sort === "newest" ? [{ createdAt: "desc" }, { id: "asc" }]
    : p.sort === "discount" ? [{ discountPercent: "desc" }, { id: "asc" }]
    : [{ trendScore: "desc" }, { id: "asc" }];

  const [items, total] = await Promise.all([
    db.product.findMany({
      where,
      orderBy,
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true, slug: true, title: true, brand: true, imageUrls: true,
        variants: { select: { priceCents: true, compareAtCents: true }, orderBy: { priceCents: "asc" }, take: 1 },
        reviews: { where: { published: true }, select: { rating: true } },
      },
    }),
    db.product.count({ where }),
  ]);
  const shaped = items.map((i) => {
    const ratings = i.reviews.map((r) => r.rating);
    return {
      id: i.id, slug: i.slug, title: i.title, brand: i.brand, image: i.imageUrls[0],
      priceCents: i.variants[0]?.priceCents ?? 0,
      compareAtCents: i.variants[0]?.compareAtCents ?? null,
      rating: ratings.length ? ratings.reduce((a, b) => a + b, 0) / ratings.length : null,
      reviewCount: ratings.length,
    };
  });
  return { items: shaped, total, page, pageSize, pages: Math.ceil(total / pageSize) };
}
