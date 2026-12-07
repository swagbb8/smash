import Link from "next/link";
import { brand } from "@/config/brand";
import { queryProducts } from "@/lib/storefront/search";
import { readRecentSlugs } from "@/lib/storefront/recent-server";
import { cardsForSlugs } from "@/lib/storefront/recommendations";
import { db } from "@/lib/db";
import { ProductCard } from "@/components/ProductCard";


const TILES = [
  ["clothing", "Clothing"], ["electronics", "Electronics"], ["automotive", "Automotive"],
  ["pet-supplies", "Pet Supplies"], ["home-decor", "Home Decor"], ["tools", "Tools"],
  ["beauty", "Beauty"], ["kitchen", "Kitchen"],
];

export default async function HomePage() {
  const recentSlugs = await readRecentSlugs();
  const [trending, deals, recent] = await Promise.all([
    queryProducts({ sort: "trending", pageSize: 8 }),
    queryProducts({ sort: "discount", pageSize: 4 }),
    cardsForSlugs(db, recentSlugs.slice(0, 6)),
  ]);
  return (
    <div className="space-y-12">
      <section className="rounded-3xl p-10 text-white" style={{ background: `linear-gradient(120deg, ${brand.colors.primary}, ${brand.colors.accent})` }}>
        <h1 className="text-4xl font-extrabold md:text-5xl">{brand.tagline}</h1>
        <p className="mt-3 max-w-xl text-white/90">Thousands of everyday picks across fashion, tech, home, pets, beauty and tools. Secure checkout, tracked delivery.</p>
        <Link href="/shop" className="mt-6 inline-block rounded-full bg-white px-6 py-3 font-semibold text-neutral-900">Shop now</Link>
      </section>

      <section>
        <h2 className="mb-4 text-xl font-bold">Shop by category</h2>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {TILES.map(([slug, name]) => (
            <Link key={slug} href={`/shop?category=${slug}`} className="rounded-xl border p-6 text-center font-semibold hover:border-current" style={{ color: "var(--brand-primary)" }}>
              {name}
            </Link>
          ))}
        </div>
      </section>

      <section>
        <h2 className="mb-4 text-xl font-bold">Trending now</h2>
        {trending.items.length === 0 ? (
          <p className="text-neutral-500">The catalogue is being prepared. Check back shortly.</p>
        ) : (
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">{trending.items.map((p) => <ProductCard key={p.id} p={p} />)}</div>
        )}
      </section>

      {recent.length > 0 ? (
        <section>
          <h2 className="mb-4 text-xl font-bold">Recently viewed</h2>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-6">{recent.map((p) => <ProductCard key={p.id} p={p} />)}</div>
        </section>
      ) : null}

      {deals.items.length > 0 ? (
        <section>
          <h2 className="mb-4 text-xl font-bold">Deals</h2>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">{deals.items.map((p) => <ProductCard key={p.id} p={p} />)}</div>
        </section>
      ) : null}
    </div>
  );
}
