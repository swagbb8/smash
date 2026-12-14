import type { Metadata } from "next";
import Link from "next/link";
import { queryProducts } from "@/lib/storefront/search";
import { ProductCard } from "@/components/ProductCard";
import { ShopFilters } from "@/components/ShopFilters";
import { STOREFRONT_CATEGORIES } from "@/config/categories";
import { departmentCovers, isListedDepartment } from "@/lib/storefront/department-covers";
import { priceLabel, readShopParams, shopHref, SORTS, toCents } from "@/lib/storefront/shop-params";

type SP = Record<string, string | string[] | undefined>;

export async function generateMetadata({ searchParams }: { searchParams: Promise<SP> }): Promise<Metadata> {
  const sp = await searchParams;
  const p = readShopParams((k) => sp[k]);
  return { title: p.q ? `“${p.q.slice(0, 60)}”` : "Shop everything" };
}

export default async function ShopPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const p = readShopParams((k) => sp[k]);
  const page = Math.max(1, Math.floor(Number(Array.isArray(sp.page) ? sp.page[0] : sp.page ?? 1)) || 1);

  const [result, covers] = await Promise.all([
    queryProducts({ q: p.q, category: p.category, sort: p.sort, page, minPrice: toCents(p.min), maxPrice: toCents(p.max) }),
    departmentCovers(STOREFRONT_CATEGORIES.map((c) => c.slug)).catch(() => null),
  ]);
  const departments = covers && covers.size > 0 ? STOREFRONT_CATEGORIES.filter((c) => isListedDepartment(covers.get(c.slug))) : [...STOREFRONT_CATEGORIES];

  const categoryName = STOREFRONT_CATEGORIES.find((c) => c.slug === p.category)?.name;
  const heading = p.q ? `“${p.q}”` : categoryName ?? "Shop everything";
  const price = priceLabel(p.min, p.max);
  const activeCount = [p.q, p.category, price, p.sort !== "trending" ? p.sort : undefined].filter(Boolean).length;
  const sortLabel = SORTS.find((s) => s.value === p.sort)?.label;

  // One-tap shortcuts. Tapping an active one turns it off.
  const quick = [
    { label: "Under $25", on: p.max === "25" && !p.min, href: shopHref(p, p.max === "25" && !p.min ? { max: undefined } : { min: undefined, max: "25" }) },
    { label: "Biggest deals", on: p.sort === "discount", href: shopHref(p, { sort: p.sort === "discount" ? "trending" : "discount" }) },
    { label: "New in", on: p.sort === "newest", href: shopHref(p, { sort: p.sort === "newest" ? "trending" : "newest" }) },
    ...departments.map((d) => ({ label: d.name, on: p.category === d.slug, href: shopHref(p, { category: p.category === d.slug ? undefined : d.slug }) })),
  ];
  const removable = [
    p.q ? { label: `“${p.q}”`, href: shopHref(p, { q: undefined }) } : null,
    price ? { label: price, href: shopHref(p, { min: undefined, max: undefined }) } : null,
    p.sort !== "trending" && sortLabel ? { label: sortLabel, href: shopHref(p, { sort: "trending" }) } : null,
    categoryName ? { label: categoryName, href: shopHref(p, { category: undefined }) } : null,
  ].filter((x): x is { label: string; href: string } => !!x);

  return (
    <div className="space-y-5">
      <div className="flex items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="type-wide truncate text-[2rem] md:text-[2.8rem]">{heading}</h1>
          <p className="mt-1 text-sm text-ink/65" aria-live="polite">{result.total === 0 ? "Nothing here yet" : `${result.total.toLocaleString("en-US")} ${result.total === 1 ? "thing" : "things"} to shop`}</p>
        </div>
        <Link href="/smash" className="hidden shrink-0 items-center gap-2 rounded-full bg-volt px-5 py-3 text-sm font-extrabold text-ink md:inline-flex">
          Swipe these instead
        </Link>
      </div>

      <div className="sticky top-[3.75rem] z-30 -mx-4 border-b border-line bg-white/92 px-4 py-2 backdrop-blur-md md:static md:mx-0 md:border-0 md:bg-transparent md:p-0">
        <div className="scroll-quiet -mx-4 flex gap-2 overflow-x-auto px-4">
          <ShopFilters params={p} departments={departments.map((d) => ({ slug: d.slug, name: d.name }))} total={result.total} activeCount={activeCount} />
          {quick.map((c) => (
            <Link key={c.label} href={c.href} scroll={false} aria-current={c.on ? "true" : undefined}
              className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-4 text-sm font-bold transition active:scale-95 ${c.on ? "bg-cobalt text-white" : "bg-paper text-ink hover:bg-line"}`}>
              {c.label}{c.on ? <span aria-hidden="true">✕</span> : null}
            </Link>
          ))}
        </div>
        {removable.length > 1 ? (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
            {removable.map((r) => (
              <Link key={r.label} href={r.href} className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-ink/20 px-3 font-semibold text-ink">
                {r.label}<span aria-hidden="true">✕</span><span className="sr-only">remove</span>
              </Link>
            ))}
            <Link href="/shop" className="inline-flex min-h-9 items-center px-2 font-bold text-cobalt underline">Clear all</Link>
          </div>
        ) : null}
      </div>

      {result.items.length === 0 ? (
        <div className="rounded-[28px] bg-paper p-8 text-center">
          <p className="type-wide text-xl">No matches</p>
          <p className="mt-2 text-sm text-ink/70">Try fewer filters or a different word.</p>
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            <Link href="/shop" className="inline-flex min-h-12 items-center rounded-full bg-cobalt px-6 font-extrabold text-white">Clear all filters</Link>
            <Link href="/smash" className="inline-flex min-h-12 items-center rounded-full bg-volt px-6 font-extrabold text-ink">Swipe the store</Link>
          </div>
        </div>
      ) : (
        <ul className="grid grid-cols-2 gap-x-3 gap-y-7 sm:gap-x-4 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {result.items.map((it) => (
            <li key={it.id}><ProductCard p={it} morph /></li>
          ))}
        </ul>
      )}

      {result.pages > 1 ? (
        <nav aria-label="Pages" className="flex items-center justify-center gap-3 pt-4 text-sm">
          {result.page > 1 ? (
            <Link href={shopHref(p, { page: String(result.page - 1) })} className="inline-flex min-h-12 items-center rounded-full bg-paper px-5 font-bold">Back</Link>
          ) : null}
          <span className="text-ink/65">Page {result.page} of {result.pages}</span>
          {result.page < result.pages ? (
            <Link href={shopHref(p, { page: String(result.page + 1) })} className="inline-flex min-h-12 items-center rounded-full bg-ink px-6 font-extrabold text-white">More</Link>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
