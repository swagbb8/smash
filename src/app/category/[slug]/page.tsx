import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { queryProducts, type SortKey } from "@/lib/storefront/search";
import { ProductCard } from "@/components/ProductCard";


type SP = Record<string, string | string[] | undefined>;
const s = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function CategoryPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SP> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const category = await db.category.findUnique({
    where: { slug },
    include: { parent: true, children: { orderBy: { name: "asc" } } },
  });
  if (!category) notFound();

  const sort = (s(sp.sort) as SortKey) ?? "trending";
  const page = Number(s(sp.page) ?? 1) || 1;
  // queryProducts includes every descendant category, so a department page lists its subcategories' products too.
  const result = await queryProducts({ category: slug, sort, page });
  const qs = (over: Record<string, string | undefined>) => {
    const merged: Record<string, string> = {};
    for (const [k, v] of Object.entries({ sort: s(sp.sort), page: undefined, ...over })) {
      if (v) merged[k] = v;
    }
    const query = new URLSearchParams(merged).toString();
    return `/category/${slug}${query ? `?${query}` : ""}`;
  };

  return (
    <div className="space-y-8">
      <nav className="text-sm text-neutral-500">
        <Link href="/shop">Shop</Link>
        {category.parent ? <> / <Link href={`/category/${category.parent.slug}`}>{category.parent.name}</Link></> : null}
        {" / "}<span className="text-neutral-800">{category.name}</span>
      </nav>

      <header className="space-y-3">
        <h1 className="type-wide text-[2.2rem] md:text-[3rem]">{category.name}</h1>
        {category.blurb ?? category.parent?.blurb ? <p data-testid="department-blurb" className="max-w-2xl text-neutral-700">{category.blurb ?? category.parent?.blurb}</p> : null}
        {category.children.length > 0 ? (
          <ul className="flex flex-wrap gap-2 text-sm">
            {category.children.map((c) => (
              <li key={c.id}>
                <Link href={`/category/${c.slug}`} className="rounded-full border px-3 py-1 hover:border-current">{c.name}</Link>
              </li>
            ))}
          </ul>
        ) : null}
      </header>

      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <p className="text-neutral-600">{result.total.toLocaleString()} products</p>
        <form action={`/category/${slug}`} className="flex items-center gap-2">
          <label htmlFor="sort">Sort</label>
          <select id="sort" name="sort" defaultValue={sort} className="rounded border px-2 py-1">
            <option value="trending">Trending</option>
            <option value="newest">Newest</option>
            <option value="price-asc">Price: low to high</option>
            <option value="price-desc">Price: high to low</option>
            <option value="discount">Best deals</option>
          </select>
          <button className="btn-primary px-3 py-1">Apply</button>
        </form>
      </div>

      {result.items.length === 0 ? (
        <p className="text-neutral-500">No products in this category yet.</p>
      ) : (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 xl:grid-cols-4">
          {result.items.map((p) => <ProductCard key={p.id} p={p} />)}
        </div>
      )}

      {result.pages > 1 ? (
        <nav className="flex items-center justify-center gap-4 text-sm">
          {result.page > 1 ? <Link className="inline-flex min-h-11 items-center px-2" href={qs({ page: String(result.page - 1) })}>← Previous</Link> : null}
          <span>Page {result.page} of {result.pages}</span>
          {result.page < result.pages ? <Link className="inline-flex min-h-11 items-center px-2" href={qs({ page: String(result.page + 1) })}>Next →</Link> : null}
        </nav>
      ) : null}
    </div>
  );
}
