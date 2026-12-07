import Link from "next/link";
import { brand } from "@/config/brand";
import { STOREFRONT_CATEGORIES } from "@/config/categories";
import { queryProducts } from "@/lib/storefront/search";
import { readRecentSlugs } from "@/lib/storefront/recent-server";
import { cardsForSlugs } from "@/lib/storefront/recommendations";
import { db } from "@/lib/db";
import { ProductCard, type CardProduct } from "@/components/ProductCard";

function ProductRow({ items }: { items: CardProduct[] }) {
  return (
    <ul className="-mx-4 flex snap-x scroll-px-4 gap-3 overflow-x-auto px-4 pb-2 md:mx-0 md:grid md:grid-cols-4 md:gap-4 md:overflow-visible md:px-0 md:scroll-px-0">
      {items.map((p) => (
        <li key={p.slug} className="w-44 shrink-0 snap-start sm:w-52 md:w-auto">
          <ProductCard p={p} />
        </li>
      ))}
    </ul>
  );
}

function EmptyNote({ children }: { children: React.ReactNode }) {
  return <p className="rounded-xl border border-dashed border-neutral-300 p-6 text-sm text-neutral-700">{children}</p>;
}

export default async function HomePage() {
  const recentSlugs = await readRecentSlugs();
  const [trending, deals, recent] = await Promise.all([
    queryProducts({ sort: "trending", pageSize: 8 }),
    queryProducts({ sort: "discount", pageSize: 48 }),
    cardsForSlugs(db, recentSlugs.slice(0, 6)),
  ]);
  // A deal needs a real compare-at price above the current price. Nothing else is labelled as a deal.
  const markedDown = deals.items.filter((p) => p.compareAtCents !== null && p.compareAtCents > p.priceCents).slice(0, 8);
  const catalogLine = trending.total > 0
    ? `Browse ${trending.total.toLocaleString("en-US")} products in ${STOREFRONT_CATEGORIES.length} categories.`
    : "Our catalogue is being prepared. Check back shortly.";

  return (
    <div className="space-y-12 md:space-y-16">
      <section
        className="relative overflow-hidden rounded-3xl p-6 text-white sm:p-10 md:p-14"
        style={{ background: `linear-gradient(120deg, ${brand.colors.primary}, ${brand.colors.accent})` }}
      >
        <p className="text-sm font-semibold uppercase tracking-widest text-white/90">{brand.name}</p>
        <h1 className="mt-2 max-w-2xl text-3xl font-extrabold leading-tight sm:text-4xl md:text-5xl">{brand.tagline}</h1>
        <p className="mt-3 max-w-xl text-base text-white/90">{catalogLine}</p>
        <div className="mt-6 flex flex-wrap gap-3">
          <Link href="/shop" className="inline-flex min-h-12 items-center rounded-full bg-white px-6 font-semibold text-neutral-900 hover:bg-neutral-100">
            Shop all products
          </Link>
          <Link href="/shop?sort=newest" className="inline-flex min-h-12 items-center rounded-full border-2 border-white px-6 font-semibold text-white hover:bg-white/10">
            New arrivals
          </Link>
        </div>
      </section>

      <section aria-labelledby="categories-heading">
        <h2 id="categories-heading" className="mb-4 text-xl font-bold">Shop by category</h2>
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {STOREFRONT_CATEGORIES.map((c) => (
            <li key={c.slug}>
              <Link href={`/shop?category=${c.slug}`} className="flex min-h-14 items-center justify-between rounded-xl border border-neutral-200 bg-white p-4 font-semibold text-neutral-900 transition hover:border-neutral-900">
                {c.name}
                <span aria-hidden="true" className="text-neutral-600">→</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="trending-heading">
        <div className="mb-4 flex items-center justify-between gap-4">
          <h2 id="trending-heading" className="text-xl font-bold">Trending</h2>
          <Link href="/shop" className="inline-flex min-h-11 items-center text-sm font-semibold underline">View all</Link>
        </div>
        {trending.items.length === 0 ? (
          <EmptyNote>No products are available to show yet. Check back shortly.</EmptyNote>
        ) : (
          <ProductRow items={trending.items} />
        )}
      </section>

      {recent.length > 0 ? (
        <section aria-labelledby="recent-heading">
          <h2 id="recent-heading" className="mb-4 text-xl font-bold">Recently viewed</h2>
          <ProductRow items={recent} />
        </section>
      ) : null}

      <section aria-labelledby="deals-heading">
        <h2 id="deals-heading" className="mb-4 text-xl font-bold">Deals</h2>
        {markedDown.length === 0 ? (
          <EmptyNote>No items are marked down right now.</EmptyNote>
        ) : (
          <ProductRow items={markedDown} />
        )}
      </section>
    </div>
  );
}
