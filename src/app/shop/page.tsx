import Link from "next/link";
import { queryProducts, type SortKey } from "@/lib/storefront/search";
import { ProductCard } from "@/components/ProductCard";
import { FilterDrawer } from "@/components/FilterDrawer";
import { STOREFRONT_CATEGORIES } from "@/config/categories";


type SP = Record<string, string | string[] | undefined>;
const s = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const SORTS: { value: SortKey; label: string }[] = [
  { value: "trending", label: "Trending" },
  { value: "newest", label: "Newest" },
  { value: "price-asc", label: "Price: low to high" },
  { value: "price-desc", label: "Price: high to low" },
  { value: "discount", label: "Best deals" },
];

const FIELD = "h-11 w-full rounded-lg border border-neutral-300 bg-white px-3 text-base md:text-sm";

/** Dollar amount from the URL to cents. Anything that is not a non-negative number is ignored. */
function dollarsToCents(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : undefined;
}

export default async function ShopPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const q = s(sp.q)?.trim() || undefined;
  const category = s(sp.category) || undefined;
  const sort = (s(sp.sort) as SortKey | undefined) ?? "trending";
  const minRaw = s(sp.min)?.trim() || undefined;
  const maxRaw = s(sp.max)?.trim() || undefined;
  const page = Math.max(1, Math.floor(Number(s(sp.page) ?? 1)) || 1);

  const result = await queryProducts({
    q, category, sort, page,
    minPrice: dollarsToCents(minRaw),
    maxPrice: dollarsToCents(maxRaw),
  });

  const qs = (over: Record<string, string | undefined>) => {
    const merged: Record<string, string> = {};
    for (const [k, v] of Object.entries({ q, category, sort: s(sp.sort), min: minRaw, max: maxRaw, ...over })) {
      if (v) merged[k] = v;
    }
    return `/shop?${new URLSearchParams(merged).toString()}`;
  };

  const categoryName = STOREFRONT_CATEGORIES.find((c) => c.slug === category)?.name;
  const heading = q ? `Results for “${q}”` : categoryName ?? "All products";
  const activeFilters = [q, category, minRaw, maxRaw].filter(Boolean).length;
  const from = result.total === 0 ? 0 : (result.page - 1) * result.pageSize + 1;
  const to = Math.min(result.page * result.pageSize, result.total);

  const filterForm = (
    <form action="/shop" className="space-y-5 text-sm">
      {sort !== "trending" ? <input type="hidden" name="sort" value={sort} /> : null}
      <label className="block">
        <span className="mb-1 block font-medium">Keyword</span>
        <input name="q" type="search" defaultValue={q ?? ""} placeholder="Title or brand" className={FIELD} />
      </label>
      <label className="block">
        <span className="mb-1 block font-medium">Category</span>
        <select name="category" defaultValue={category ?? ""} className={FIELD}>
          <option value="">All categories</option>
          {STOREFRONT_CATEGORIES.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}
        </select>
      </label>
      <fieldset>
        <legend className="mb-1 font-medium">Price (USD)</legend>
        <div className="grid grid-cols-2 gap-2">
          <label className="block text-neutral-700">
            Min
            <input name="min" type="number" inputMode="decimal" min={0} step="any" defaultValue={minRaw ?? ""} placeholder="0" className={`${FIELD} mt-1`} />
          </label>
          <label className="block text-neutral-700">
            Max
            <input name="max" type="number" inputMode="decimal" min={0} step="any" defaultValue={maxRaw ?? ""} placeholder="Any" className={`${FIELD} mt-1`} />
          </label>
        </div>
      </fieldset>
      <div className="space-y-3 pt-2">
        <button type="submit" className="btn-primary w-full">Show results</button>
        <Link href="/shop" className="inline-flex min-h-11 w-full items-center justify-center text-sm font-semibold underline">Clear all filters</Link>
      </div>
    </form>
  );

  return (
    <div className="space-y-6">
      <h1 className="type-wide text-[2rem] md:text-[2.6rem]">{heading}</h1>

      <div className="grid gap-6 md:grid-cols-[240px_minmax(0,1fr)] md:gap-8">
        <FilterDrawer activeCount={activeFilters}>{filterForm}</FilterDrawer>

        <section aria-label="Products" className="min-w-0">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-neutral-200 pb-4">
            <p className="text-sm text-neutral-700" aria-live="polite">
              {result.total === 0 ? "No products" : `Showing ${from}–${to} of ${result.total.toLocaleString("en-US")} products`}
            </p>
            <form action="/shop" className="flex items-center gap-2">
              {q ? <input type="hidden" name="q" value={q} /> : null}
              {category ? <input type="hidden" name="category" value={category} /> : null}
              {minRaw ? <input type="hidden" name="min" value={minRaw} /> : null}
              {maxRaw ? <input type="hidden" name="max" value={maxRaw} /> : null}
              <label htmlFor="sort-select" className="text-sm font-medium">Sort by</label>
              <select id="sort-select" name="sort" defaultValue={sort} className="h-11 rounded-full border border-neutral-300 bg-white px-4 text-sm">
                {SORTS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
              <button type="submit" className="h-11 rounded-full border border-neutral-300 bg-white px-4 text-sm font-semibold hover:border-neutral-900">Sort</button>
            </form>
          </div>

          {result.items.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-neutral-300 p-8 text-center">
              <p className="font-semibold">No products match these filters.</p>
              <p className="mt-1 text-sm text-neutral-700">Try a different keyword or clear the filters.</p>
              <Link href="/shop" className="btn-primary mt-5">Clear all filters</Link>
            </div>
          ) : (
            <ul className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 xl:grid-cols-4">
              {result.items.map((p) => (
                <li key={p.id}><ProductCard p={p} /></li>
              ))}
            </ul>
          )}

          {result.pages > 1 ? (
            <nav aria-label="Pagination" className="mt-8 flex items-center justify-center gap-3 text-sm">
              {result.page > 1 ? (
                <Link href={qs({ page: String(result.page - 1) })} className="inline-flex min-h-11 items-center rounded-full border border-neutral-300 px-4 font-semibold hover:border-neutral-900">← Previous</Link>
              ) : null}
              <span className="text-neutral-700">Page {result.page} of {result.pages}</span>
              {result.page < result.pages ? (
                <Link href={qs({ page: String(result.page + 1) })} className="inline-flex min-h-11 items-center rounded-full border border-neutral-300 px-4 font-semibold hover:border-neutral-900">Next →</Link>
              ) : null}
            </nav>
          ) : null}
        </section>
      </div>
    </div>
  );
}
