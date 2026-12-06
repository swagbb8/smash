import Link from "next/link";
import { queryProducts, type SortKey } from "@/lib/storefront/search";
import { ProductCard } from "@/components/ProductCard";


type SP = Record<string, string | string[] | undefined>;
const s = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function ShopPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const sort = (s(sp.sort) as SortKey) ?? "trending";
  const minP = s(sp.min) ? Math.round(Number(s(sp.min)) * 100) : undefined;
  const maxP = s(sp.max) ? Math.round(Number(s(sp.max)) * 100) : undefined;
  const page = Number(s(sp.page) ?? 1) || 1;
  const result = await queryProducts({ q: s(sp.q), category: s(sp.category), sort, minPrice: minP, maxPrice: maxP, page });
  const qs = (over: Record<string, string | undefined>) => {
    const merged: Record<string, string> = {};
    for (const [k, v] of Object.entries({ q: s(sp.q), category: s(sp.category), sort: s(sp.sort), min: s(sp.min), max: s(sp.max), ...over })) {
      if (v) merged[k] = v;
    }
    return `/shop?${new URLSearchParams(merged).toString()}`;
  };
  return (
    <div className="grid gap-6 md:grid-cols-[220px_1fr]">
      <aside className="space-y-6 text-sm">
        <form className="space-y-3" action="/shop">
          <h2 className="font-bold">Filters</h2>
          {s(sp.category) ? <input type="hidden" name="category" value={s(sp.category)} /> : null}
          <label className="block">Search
            <input name="q" defaultValue={s(sp.q)} className="mt-1 w-full rounded border px-2 py-1" />
          </label>
          <div className="flex gap-2">
            <label className="flex-1">Min $<input name="min" type="number" min="0" defaultValue={s(sp.min)} className="mt-1 w-full rounded border px-2 py-1" /></label>
            <label className="flex-1">Max $<input name="max" type="number" min="0" defaultValue={s(sp.max)} className="mt-1 w-full rounded border px-2 py-1" /></label>
          </div>
          <label className="block">Sort
            <select name="sort" defaultValue={sort} className="mt-1 w-full rounded border px-2 py-1">
              <option value="trending">Trending</option>
              <option value="newest">Newest</option>
              <option value="price-asc">Price: low to high</option>
              <option value="price-desc">Price: high to low</option>
              <option value="discount">Best deals</option>
            </select>
          </label>
          <button className="btn-primary w-full">Apply</button>
          <Link href="/shop" className="block text-center text-neutral-500">Clear all</Link>
        </form>
      </aside>
      <section>
        <p className="mb-4 text-sm text-neutral-600">{result.total.toLocaleString()} products</p>
        {result.items.length === 0 ? (
          <p className="text-neutral-500">No products match these filters.</p>
        ) : (
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 xl:grid-cols-4">
            {result.items.map((p) => <ProductCard key={p.id} p={p} />)}
          </div>
        )}
        {result.pages > 1 ? (
          <nav className="mt-8 flex items-center justify-center gap-4 text-sm">
            {result.page > 1 ? <Link href={qs({ page: String(result.page - 1) })}>← Previous</Link> : null}
            <span>Page {result.page} of {result.pages}</span>
            {result.page < result.pages ? <Link href={qs({ page: String(result.page + 1) })}>Next →</Link> : null}
          </nav>
        ) : null}
      </section>
    </div>
  );
}
