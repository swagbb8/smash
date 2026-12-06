import type { Prisma, PrismaClient } from "@prisma/client";
import { PAID_ORDER_STATUSES } from "../orders/statuses";
import { sellableProductWhere } from "./visibility";

export interface StorefrontCard {
  id: string;
  slug: string;
  title: string;
  brand: string | null;
  image?: string;
  priceCents: number;
  compareAtCents: number | null;
  rating: number | null;
  reviewCount: number;
}

export type Recommendation = { card: StorefrontCard; source: "recent" | "bestseller" };

const CARD_SELECT = {
  id: true,
  slug: true,
  title: true,
  brand: true,
  imageUrls: true,
  variants: {
    where: { available: true },
    select: { priceCents: true, compareAtCents: true },
    orderBy: { priceCents: "asc" },
    take: 1,
  },
  reviews: { where: { published: true }, select: { rating: true } },
} satisfies Prisma.ProductSelect;

type CardRow = Prisma.ProductGetPayload<{ select: typeof CARD_SELECT }>;

function toCard(p: CardRow): StorefrontCard {
  const ratings = p.reviews.map((r) => r.rating);
  return {
    id: p.id,
    slug: p.slug,
    title: p.title,
    brand: p.brand,
    image: p.imageUrls[0],
    priceCents: p.variants[0]?.priceCents ?? 0,
    compareAtCents: p.variants[0]?.compareAtCents ?? null,
    rating: ratings.length ? ratings.reduce((a, b) => a + b, 0) / ratings.length : null,
    reviewCount: ratings.length,
  };
}

/** Sellable products for the given slugs, in the order given. Unknown or unsellable slugs are skipped. */
export async function cardsForSlugs(db: PrismaClient, slugs: string[], exclude: { slug?: string; productId?: string } = {}): Promise<StorefrontCard[]> {
  const wanted = slugs.filter((s) => s !== exclude.slug);
  if (wanted.length === 0) return [];
  const rows = await db.product.findMany({ where: { slug: { in: wanted }, ...sellableProductWhere() }, select: CARD_SELECT });
  const bySlug = new Map(rows.map((r) => [r.slug, r]));
  return wanted
    .map((s) => bySlug.get(s))
    .filter((r): r is CardRow => !!r && r.id !== exclude.productId)
    .map(toCard);
}

/** Sellable products for the given ids, in the order given. */
async function cardsForIds(db: PrismaClient, ids: string[]): Promise<StorefrontCard[]> {
  if (ids.length === 0) return [];
  const rows = await db.product.findMany({ where: { id: { in: ids }, ...sellableProductWhere() }, select: CARD_SELECT });
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter((r): r is CardRow => !!r).map(toCard);
}

/**
 * "Customers also viewed": the visitor's own recent views first (cookie order), then the best-selling
 * products in the same category as the fallback. Nothing here exposes other customers' data.
 */
export async function customersAlsoViewed(
  db: PrismaClient,
  input: { productId: string; slug: string; categoryId: string | null; recentSlugs: string[]; limit?: number },
): Promise<Recommendation[]> {
  const limit = input.limit ?? 4;
  const recent = (await cardsForSlugs(db, input.recentSlugs, { slug: input.slug, productId: input.productId }))
    .slice(0, limit)
    .map((card): Recommendation => ({ card, source: "recent" }));
  const out = [...recent];
  const missing = limit - out.length;
  if (missing > 0 && input.categoryId) {
    const exclude = [input.productId, ...out.map((r) => r.card.id)];
    const top = await db.orderItem.groupBy({
      by: ["productId"],
      where: {
        productId: { notIn: exclude },
        product: { categoryId: input.categoryId, ...sellableProductWhere() },
        order: { status: { in: [...PAID_ORDER_STATUSES] } },
      },
      _sum: { quantity: true },
      orderBy: { _sum: { quantity: "desc" } },
      take: missing,
    });
    for (const card of await cardsForIds(db, top.map((t) => t.productId))) {
      out.push({ card, source: "bestseller" });
    }
  }
  return out;
}
