import { db } from "../db";
import { feedPage, FEED_MAX_PAGES, FEED_PAGE, type FeedCard, type FeedKey } from "./home-feed";
import { queryProducts } from "./search";
import { sellableVariantWhere } from "./visibility";

/**
 * Smash or Pass deck. The main deck deals For you, then Popular, then New, so it keeps going.
 * Theme decks deal one slice of the store: Under $25, Deals, or a single department.
 * Each card says whether it can go straight into the cart: only products with exactly one buyable option can;
 * the rest open the product page so the shopper picks size or colour.
 */
export const DECK_SOURCES: FeedKey[] = ["for-you", "popular", "new"];
export const DECK_MAX_PAGE = DECK_SOURCES.length * FEED_MAX_PAGES;
/** A department deck stops after this many pages. */
export const DEPT_MAX_PAGE = 20;

export type DeckCard = FeedCard & { variantId: string | null };
export type DeckMode = "for-you" | "under-25" | "deals" | `dept:${string}`;

export function parseDeckMode(v: unknown, departments: readonly string[]): DeckMode {
  if (v === "under-25" || v === "deals") return v;
  if (typeof v === "string" && v.startsWith("dept:") && departments.includes(v.slice(5))) return v as DeckMode;
  return "for-you";
}

export function deckSource(page: number): { feed: FeedKey; page: number } | null {
  if (!Number.isInteger(page) || page < 1 || page > DECK_MAX_PAGE) return null;
  const i = Math.floor((page - 1) / FEED_MAX_PAGES);
  return { feed: DECK_SOURCES[i], page: ((page - 1) % FEED_MAX_PAGES) + 1 };
}

/** Next page to ask for after `page` in the main deck: skips the rest of a source that has run out. */
export function nextDeckPage(page: number, sourceDone: boolean): number {
  if (!sourceDone) return page + 1;
  const i = Math.floor((page - 1) / FEED_MAX_PAGES);
  return (i + 1) * FEED_MAX_PAGES + 1;
}

async function withQuickAdd(cards: FeedCard[]): Promise<DeckCard[]> {
  const slugs = cards.map((c) => c.slug);
  const rows = slugs.length
    ? await db.product.findMany({ where: { slug: { in: slugs } }, select: { slug: true, variants: { where: sellableVariantWhere(), select: { id: true }, take: 2 } } })
    : [];
  const single = new Map(rows.map((p) => [p.slug, p.variants.length === 1 ? p.variants[0].id : null]));
  return cards.map((c) => ({ ...c, variantId: single.get(c.slug) ?? null }));
}

const toFeedCard = (c: FeedCard): FeedCard => ({ slug: c.slug, title: c.title, brand: c.brand, image: c.image, priceCents: c.priceCents, compareAtCents: c.compareAtCents, rating: c.rating, reviewCount: c.reviewCount });

export async function deckPage(page: number, recentSlugs: string[], mode: DeckMode = "for-you"): Promise<{ items: DeckCard[]; next: number | null }> {
  if (!Number.isInteger(page) || page < 1) return { items: [], next: null };

  if (mode.startsWith("dept:")) {
    if (page > DEPT_MAX_PAGE) return { items: [], next: null };
    const r = await queryProducts({ category: mode.slice(5), sort: "trending", page, pageSize: FEED_PAGE });
    const items = await withQuickAdd(r.items.map(toFeedCard));
    return { items, next: r.items.length === FEED_PAGE && page < DEPT_MAX_PAGE ? page + 1 : null };
  }

  if (mode === "under-25" || mode === "deals") {
    if (page > FEED_MAX_PAGES) return { items: [], next: null };
    const r = await feedPage(mode, page, []);
    return { items: await withQuickAdd(r.items), next: r.done ? null : page + 1 };
  }

  const src = deckSource(page);
  if (!src) return { items: [], next: null };
  const r = await feedPage(src.feed, src.page, src.feed === "for-you" ? recentSlugs : []);
  const next = nextDeckPage(page, r.done);
  return { items: await withQuickAdd(r.items), next: next <= DECK_MAX_PAGE ? next : null };
}
