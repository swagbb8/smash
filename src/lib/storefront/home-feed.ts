import { queryProducts } from "./search";
import { forYouCards } from "./for-you";
import type { StorefrontCard } from "./recommendations";

// The home feed: one grid, switched by tabs. Each tab links to the full list in the shop.
export const FEEDS = [
  { key: "for-you", label: "For you", more: "/shop" },
  { key: "popular", label: "Popular", more: "/shop?sort=trending" },
  { key: "new", label: "New", more: "/shop?sort=newest" },
  { key: "under-25", label: "Under $25", more: "/shop?max=25&sort=trending" },
  { key: "deals", label: "Deals", more: "/shop?sort=discount" },
] as const;
export type FeedKey = (typeof FEEDS)[number]["key"];
export const FEED_PAGE = 24;
/** The feed keeps loading as you scroll, up to this many pages; after that it hands over to the shop. */
export const FEED_MAX_PAGES = 8;

export function isFeed(v: unknown): v is FeedKey {
  return typeof v === "string" && FEEDS.some((f) => f.key === v);
}

export type FeedCard = Pick<StorefrontCard, "slug" | "title" | "brand" | "image" | "priceCents" | "compareAtCents" | "rating" | "reviewCount">;

const toCard = (c: FeedCard): FeedCard => ({
  slug: c.slug, title: c.title, brand: c.brand, image: c.image, priceCents: c.priceCents,
  compareAtCents: c.compareAtCents, rating: c.rating, reviewCount: c.reviewCount,
});

/** One page of a feed (1-based). `done` is true when there is nothing after it. */
export async function feedPage(feed: FeedKey, page: number, recentSlugs: string[]): Promise<{ items: FeedCard[]; done: boolean }> {
  const p = Math.max(1, Math.min(FEED_MAX_PAGES, Math.floor(page)));
  let items: FeedCard[];
  if (feed === "for-you") {
    const all = await forYouCards(recentSlugs, FEED_PAGE * p);
    items = all.slice(FEED_PAGE * (p - 1));
  } else if (feed === "deals") {
    // A deal needs a real compare-at price above the current price. Nothing else is labelled as a deal.
    const r = await queryProducts({ sort: "discount", page: p, pageSize: FEED_PAGE * 2 });
    items = r.items.filter((c) => c.compareAtCents !== null && c.compareAtCents > c.priceCents).slice(0, FEED_PAGE);
  } else {
    const q = feed === "popular" ? { sort: "trending" as const } : feed === "new" ? { sort: "newest" as const } : { sort: "trending" as const, maxPrice: 2500 };
    items = (await queryProducts({ ...q, page: p, pageSize: FEED_PAGE })).items;
  }
  return { items: items.map(toCard), done: items.length < FEED_PAGE || p >= FEED_MAX_PAGES };
}
