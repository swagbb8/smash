import { db } from "../db";
import { feedPage, FEED_MAX_PAGES, type FeedCard, type FeedKey } from "./home-feed";
import { sellableVariantWhere } from "./visibility";

/**
 * Smash or Pass deck. It deals the For you feed first, then Popular, then New, so it keeps going.
 * Each card says whether it can go straight into the cart: only products with exactly one buyable option can;
 * the rest open the product page so the shopper picks size or colour.
 */
export const DECK_SOURCES: FeedKey[] = ["for-you", "popular", "new"];
export const DECK_MAX_PAGE = DECK_SOURCES.length * FEED_MAX_PAGES;

export type DeckCard = FeedCard & { variantId: string | null };

export function deckSource(page: number): { feed: FeedKey; page: number } | null {
  if (!Number.isInteger(page) || page < 1 || page > DECK_MAX_PAGE) return null;
  const i = Math.floor((page - 1) / FEED_MAX_PAGES);
  return { feed: DECK_SOURCES[i], page: ((page - 1) % FEED_MAX_PAGES) + 1 };
}

export async function deckPage(page: number, recentSlugs: string[]): Promise<{ items: DeckCard[]; next: number | null }> {
  const src = deckSource(page);
  if (!src) return { items: [], next: null };
  const r = await feedPage(src.feed, src.page, src.feed === "for-you" ? recentSlugs : []);
  const slugs = r.items.map((c) => c.slug);
  const rows = slugs.length
    ? await db.product.findMany({ where: { slug: { in: slugs } }, select: { slug: true, variants: { where: sellableVariantWhere(), select: { id: true }, take: 2 } } })
    : [];
  const single = new Map(rows.map((p) => [p.slug, p.variants.length === 1 ? p.variants[0].id : null]));
  const items = r.items.map((c) => ({ ...c, variantId: single.get(c.slug) ?? null }));
  // When one source runs out, the next page moves on to the next source.
  const next = nextDeckPage(page, r.done);
  return { items, next: next <= DECK_MAX_PAGE ? next : null };
}

/** Next page to ask for after `page`: skips the rest of a source that has run out. */
export function nextDeckPage(page: number, sourceDone: boolean): number {
  if (!sourceDone) return page + 1;
  const i = Math.floor((page - 1) / FEED_MAX_PAGES);
  return (i + 1) * FEED_MAX_PAGES + 1;
}
