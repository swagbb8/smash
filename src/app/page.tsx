import Link from "next/link";
import { brand } from "@/config/brand";
import { STOREFRONT_CATEGORIES } from "@/config/categories";
import { queryProducts } from "@/lib/storefront/search";
import { readRecentSlugs } from "@/lib/storefront/recent-server";
import { cardsForSlugs } from "@/lib/storefront/recommendations";
import { departmentCovers, showcaseSlugs, type DepartmentCover } from "@/lib/storefront/department-covers";
import { getPricingPolicy } from "@/lib/commerce/policy";
import { getSupportPolicy } from "@/lib/support/policy";
import { money } from "@/lib/format";
import { db } from "@/lib/db";
import { ProductCard, type CardProduct } from "@/components/ProductCard";
import { ProductImage } from "@/components/ProductImage";
import { KitCard } from "@/components/KitCard";
import { storefrontKits, type KitView } from "@/lib/kits/queries";

/** "$50" rather than "$50.00" for round amounts in running text. */
const roundMoney = (cents: number) => (cents % 100 === 0 ? `$${(cents / 100).toLocaleString("en-US")}` : money(cents));

function ProductRow({ items }: { items: CardProduct[] }) {
  return (
    <ul className="scroll-quiet -mx-4 flex snap-x scroll-px-4 gap-4 overflow-x-auto px-4 pb-2 md:mx-0 md:grid md:grid-cols-4 md:gap-x-5 md:gap-y-8 md:overflow-visible md:px-0 md:scroll-px-0 lg:grid-cols-6">
      {items.map((p) => (
        <li key={p.slug} className="w-40 shrink-0 snap-start sm:w-48 md:w-auto">
          <ProductCard p={p} />
        </li>
      ))}
    </ul>
  );
}

function SectionHead({ id, title, href, linkText }: { id: string; title: string; href?: string; linkText?: string }) {
  return (
    <div className="mb-5 flex items-end justify-between gap-4">
      <h2 id={id} className="type-wide text-[1.9rem] sm:text-[2.4rem]">{title}</h2>
      {href ? <Link href={href} className="inline-flex min-h-11 shrink-0 items-center text-sm font-bold text-cobalt underline-offset-4 hover:underline">{linkText}</Link> : null}
    </div>
  );
}

// Where each photo sits in the hero pile: position and size as % of the pile, tilt in degrees. The middle one is in front.
const PILE = [
  { left: 2, top: 6, w: 44, tilt: -7, z: 1 },
  { left: 50, top: 0, w: 42, tilt: 6, z: 2 },
  { left: 25, top: 36, w: 48, tilt: -2, z: 5 },
  { left: 0, top: 60, w: 36, tilt: 8, z: 3 },
  { left: 63, top: 54, w: 35, tilt: -9, z: 4 },
];

function PhotoPile({ items }: { items: CardProduct[] }) {
  return (
    <div className="relative mx-auto aspect-[1/0.98] w-full max-w-[26rem] md:max-w-[30rem]">
      {items.slice(0, PILE.length).map((p, i) => {
        const s = PILE[i];
        return (
          <Link
            key={p.slug}
            href={`/product/${p.slug}`}
            aria-label={`${p.title}, ${money(p.priceCents)}`}
            className="pile-photo absolute rounded-[22px] bg-white p-2 shadow-[0_18px_40px_-12px_rgba(21,19,61,0.55)] hover:z-10"
            style={{ left: `${s.left}%`, top: `${s.top}%`, width: `${s.w}%`, zIndex: s.z, ["--tilt" as string]: `${s.tilt}deg`, ["--delay" as string]: `${120 + i * 90}ms` }}
          >
            <span className="block aspect-square overflow-hidden rounded-2xl bg-white">
              <ProductImage src={p.image} alt="" loading="eager" />
            </span>
            <span className="absolute -bottom-2 left-3 rounded-full bg-volt px-2.5 py-1 text-sm font-extrabold text-ink shadow-sm">{money(p.priceCents)}</span>
          </Link>
        );
      })}
    </div>
  );
}

function Fact({ path, children }: { path: string; children: React.ReactNode }) {
  return (
    <li className="flex items-center gap-3 text-sm font-semibold text-ink">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-paper text-cobalt">
        <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={path} /></svg>
      </span>
      {children}
    </li>
  );
}

function DepartmentTile({ name, slug, cover }: { name: string; slug: string; cover: DepartmentCover }) {
  return (
    <Link href={`/category/${slug}`} className="group block rounded-[30px] p-1 -m-1">
      <span className="block aspect-square overflow-hidden rounded-[28px] bg-paper">
        <ProductImage src={cover.image} alt="" className="mix-blend-multiply transition duration-500 group-hover:scale-[1.05]" />
      </span>
      <span className="mt-2.5 block px-1 font-bold text-ink group-hover:text-cobalt">{name}</span>
      <span className="block px-1 text-xs text-ink/60">{cover.count.toLocaleString("en-US")} {cover.count === 1 ? "item" : "items"}</span>
    </Link>
  );
}

export default async function HomePage() {
  const recentSlugs = await readRecentSlugs();
  const [trending, deals, recent, covers, pricing, support, showcase, kits] = await Promise.all([
    queryProducts({ sort: "trending", pageSize: 12 }),
    queryProducts({ sort: "discount", pageSize: 48 }),
    cardsForSlugs(db, recentSlugs.slice(0, 6)),
    departmentCovers(STOREFRONT_CATEGORIES.map((c) => c.slug)).catch(() => new Map<string, DepartmentCover>()),
    getPricingPolicy(db).catch(() => null),
    getSupportPolicy(db).catch(() => null),
    showcaseSlugs(17).then((slugs) => cardsForSlugs(db, slugs)).catch(() => [] as CardProduct[]),
    storefrontKits(db, { take: 8 }).catch(() => [] as KitView[]),
  ]);
  // Real-supplier products with photos lead the page; the plain trending list fills in when there are too few.
  const featured = showcase.length >= 6 ? showcase : trending.items;
  const pile = featured.filter((p) => p.image).slice(0, 5);
  const trendingRow = showcase.length >= 6 ? showcase.slice(pile.length, pile.length + 12) : trending.items;
  // A deal needs a real compare-at price above the current price. Nothing else is labelled as a deal.
  const markedDown = deals.items.filter((p) => p.compareAtCents !== null && p.compareAtCents > p.priceCents).slice(0, 12);
  const departments = STOREFRONT_CATEGORIES.flatMap((c) => {
    const cover = covers.get(c.slug);
    return cover && cover.count > 0 ? [{ ...c, cover }] : [];
  });
  const freeOver = pricing && pricing.freeShippingThresholdCents > 0 ? pricing.freeShippingThresholdCents : null;
  const catalogLine = trending.total > 0
    ? `${trending.total.toLocaleString("en-US")} products across ${Math.max(departments.length, 1)} departments${freeOver ? `, with free US shipping on orders over ${roundMoney(freeOver)}` : ""}.`
    : "Our catalogue is being prepared. Check back shortly.";

  return (
    <div className="space-y-14 md:space-y-20">
      <section className="on-dark relative isolate overflow-hidden rounded-[32px] bg-cobalt text-white">
        <div className={`grid items-center gap-10 px-6 pb-10 pt-10 sm:px-10 md:py-16 lg:px-14 ${pile.length >= 3 ? "md:grid-cols-[1.05fr_1fr]" : ""}`}>
          <div>
            <h1 className="type-wide max-w-[12ch] text-[clamp(2.6rem,8.5vw,5.4rem)]">{brand.tagline}</h1>
            <p className="mt-6 max-w-md text-base leading-relaxed text-white/85 sm:text-lg">{catalogLine}</p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link href="/shop" className="inline-flex min-h-12 items-center rounded-full bg-volt px-7 font-extrabold text-ink hover:brightness-105">
                Shop everything
              </Link>
              <Link href="/shop?sort=newest" className="inline-flex min-h-12 items-center rounded-full px-6 font-bold text-white ring-2 ring-inset ring-white/50 hover:bg-white/10">
                New arrivals
              </Link>
            </div>
          </div>
          {pile.length >= 3 ? <PhotoPile items={pile} /> : null}
        </div>
      </section>

      <ul aria-label="Shopping with us" className="grid gap-4 sm:grid-cols-3">
        {freeOver ? <Fact path="M3 7h11v9H3zM14 10h4l3 3v3h-7M7 19.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Zm10 0a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z">Free shipping on orders over {roundMoney(freeOver)}</Fact> : null}
        {support && support.returnWindowDays > 0 ? <Fact path="M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4">{support.returnWindowDays}-day returns</Fact> : null}
        <Fact path="M6 11V8a6 6 0 1 1 12 0v3M5 11h14v10H5z">Secure checkout with Stripe</Fact>
      </ul>

      {departments.length > 0 ? (
        <section aria-labelledby="departments-heading">
          <SectionHead id="departments-heading" title="Departments" href="/shop" linkText="All products" />
          <ul className="grid grid-cols-3 gap-x-3 gap-y-6 sm:grid-cols-4 lg:grid-cols-7">
            {departments.map((d) => (
              <li key={d.slug}><DepartmentTile name={d.name} slug={d.slug} cover={d.cover} /></li>
            ))}
          </ul>
        </section>
      ) : null}

      {kits.length > 0 ? (
        <section aria-labelledby="kits-heading">
          <SectionHead id="kits-heading" title="Kits" href="/kits" linkText="All kits" />
          <p className="-mt-2 mb-5 max-w-xl text-sm text-ink/70">Sets of things that go together. Add a whole kit in one tap.</p>
          <ul className="scroll-quiet -mx-4 flex snap-x scroll-px-4 gap-4 overflow-x-auto px-4 pb-2 md:mx-0 md:grid md:grid-cols-4 md:overflow-visible md:px-0">
            {kits.map((k) => (
              <li key={k.slug} className="w-56 shrink-0 snap-start md:w-auto"><KitCard kit={k} /></li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby="trending-heading">
        <SectionHead id="trending-heading" title="Trending now" href="/shop" linkText="View all" />
        {trendingRow.length === 0 ? (
          <p className="rounded-2xl bg-paper p-6 text-sm text-ink/70">No products are available to show yet. Check back shortly.</p>
        ) : (
          <ProductRow items={trendingRow} />
        )}
      </section>

      {markedDown.length > 0 ? (
        <section aria-labelledby="deals-heading">
          <SectionHead id="deals-heading" title="Deals" href="/shop?sort=discount" linkText="All deals" />
          <ProductRow items={markedDown} />
        </section>
      ) : null}

      {recent.length > 0 ? (
        <section aria-labelledby="recent-heading">
          <SectionHead id="recent-heading" title="Recently viewed" />
          <ProductRow items={recent} />
        </section>
      ) : null}
    </div>
  );
}
