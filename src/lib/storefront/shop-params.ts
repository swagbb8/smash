import type { SortKey } from "./search";

export const SORTS: { value: SortKey; label: string }[] = [
  { value: "trending", label: "Trending" },
  { value: "newest", label: "Newest" },
  { value: "price-asc", label: "Lowest price" },
  { value: "price-desc", label: "Highest price" },
  { value: "discount", label: "Biggest deals" },
];

export const PRICE_PRESETS = [
  { label: "Under $10", min: undefined, max: "10" },
  { label: "$10 to $25", min: "10", max: "25" },
  { label: "$25 to $50", min: "25", max: "50" },
  { label: "$50 to $100", min: "50", max: "100" },
  { label: "$100 and up", min: "100", max: undefined },
] as const;

export type ShopParams = { q?: string; category?: string; sort: SortKey; min?: string; max?: string };

const SORT_KEYS = new Set(SORTS.map((s) => s.value));
const one = (v: string | string[] | null | undefined) => (Array.isArray(v) ? v[0] : v ?? undefined);
const money = (v: string | undefined) => (v && /^\d{1,6}(\.\d{1,2})?$/.test(v.trim()) ? v.trim() : undefined);

/** Reads shop filters from the URL. Unknown or malformed values are dropped, never passed on. */
export function readShopParams(get: (k: string) => string | string[] | null | undefined): ShopParams {
  const sort = one(get("sort"));
  return {
    q: one(get("q"))?.trim().slice(0, 100) || undefined,
    category: one(get("category"))?.trim().slice(0, 80) || undefined,
    sort: sort && SORT_KEYS.has(sort as SortKey) ? (sort as SortKey) : "trending",
    min: money(one(get("min"))),
    max: money(one(get("max"))),
  };
}

/** Builds a /shop link from params plus changes; empty values and the default sort are left out. */
export function shopHref(p: ShopParams, change: Partial<Record<keyof ShopParams | "page", string | undefined>> = {}): string {
  const merged: Record<string, string | undefined> = { q: p.q, category: p.category, sort: p.sort === "trending" ? undefined : p.sort, min: p.min, max: p.max, ...change };
  if (merged.sort === "trending") merged.sort = undefined;
  const qs = new URLSearchParams();
  for (const k of ["q", "category", "sort", "min", "max", "page"]) if (merged[k]) qs.set(k, merged[k]!);
  const s = qs.toString();
  return s ? `/shop?${s}` : "/shop";
}

export function priceLabel(min?: string, max?: string): string | null {
  if (!min && !max) return null;
  if (min && max) return `$${min} to $${max}`;
  return min ? `$${min} and up` : `Under $${max}`;
}

export const toCents = (v?: string) => (v ? Math.round(Number(v) * 100) : undefined);
