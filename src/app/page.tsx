import Link from "next/link";
import { PlayOnView } from "@/components/PlayOnView";
import { sellableProductWhere } from "@/lib/storefront/visibility";
import { brand } from "@/config/brand";
import { STOREFRONT_CATEGORIES } from "@/config/categories";
import { readRecentSlugs } from "@/lib/storefront/recent-server";
import { cardsForSlugs } from "@/lib/storefront/recommendations";
import { FEEDS, feedPage, isFeed, type FeedKey } from "@/lib/storefront/home-feed";
import { FeedMore } from "@/components/FeedMore";
import { departmentCovers, isListedDepartment, showcaseSlugs, type DepartmentCover } from "@/lib/storefront/department-covers";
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

function SectionHead({ id, title, href, linkText }: { id: string; title: string; href?: string; linkText?: string }) {
  return (
    <div className="mb-4 flex items-end justify-between gap-4">
      <h2 id={id} className="type-wide text-[1.7rem] sm:text-[2.2rem]">{title}</h2>
      {href ? <Link href={href} className="inline-flex min-h-11 shrink-0 items-center text-sm font-bold text-cobalt underline-offset-4 hover:underline">{linkText}</Link> : null}
    </div>
  );
}

/**
 * Hero preview of Smash or Pass: three real product cards stacked like the deck. Once, after the page loads, the top
 * card tips right, gets the SMASH stamp and flies off, and the next card rises. The whole stack opens the deck.
 */
function DeckTeaser({ items }: { items: CardProduct[] }) {
  const cards = items.slice(0, 3);
  return (
    <PlayOnView className="mx-auto w-full max-w-[15rem] sm:max-w-[19rem] md:max-w-[23rem]">
    <Link href="/smash" aria-label="Start Smash or pass" className="teaser group relative block aspect-[4/5] w-full">
      {cards.map((p, i) => (
        <span key={p.slug} className={`teaser-card absolute inset-0 overflow-hidden rounded-[26px] bg-white shadow-[0_24px_50px_-20px_rgba(21,19,61,0.7)] teaser-${i}`} style={{ zIndex: 3 - i }}>
          <span className="absolute inset-0 bg-paper"><ProductImage src={p.image} alt="" loading="eager" className="mix-blend-multiply" /></span>
          <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-ink via-ink/75 to-transparent px-4 pb-4 pt-16 text-left">
            <span className="line-clamp-1 block text-sm font-bold text-white">{p.title}</span>
            <span className="block text-xl font-black text-white">{money(p.priceCents)}</span>
          </span>
          {i === 0 ? <span aria-hidden="true" className="teaser-stamp absolute left-4 top-5 rounded-xl bg-volt px-3 py-1 text-[1.6rem] font-black text-ink" style={{ fontStretch: "125%" }}>SMASH</span> : null}
        </span>
      ))}
      <span className="absolute -bottom-4 left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded-full bg-ink px-4 py-2 text-sm font-extrabold text-white shadow-lg transition group-hover:bg-volt group-hover:text-ink">Tap to start swiping</span>
    </Link>
    </PlayOnView>
  );
}

/** Round photo chips, one per department that has products: the quickest way into the catalogue on a phone. */
function DepartmentStrip({ departments }: { departments: { slug: string; name: string; cover: DepartmentCover }[] }) {
  return (
    <ul className="scroll-quiet -mx-4 flex gap-4 overflow-x-auto px-4 pb-1 md:mx-0 md:flex-wrap md:justify-between md:overflow-visible md:px-0">
      {departments.map((d) => (
        <li key={d.slug} className="shrink-0">
          <Link href={`/category/${d.slug}`} className="group flex w-[4.75rem] flex-col items-center gap-2 rounded-2xl text-center sm:w-[5.5rem]">
            <span className="block h-[4.75rem] w-[4.75rem] overflow-hidden rounded-full bg-paper ring-2 ring-transparent transition group-hover:ring-cobalt sm:h-[5.5rem] sm:w-[5.5rem]">
              <ProductImage src={d.cover.image} alt="" className="mix-blend-multiply" />
            </span>
            <span className="text-xs font-semibold leading-tight text-ink">{d.name}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function FeedTabs({ active, available }: { active: FeedKey; available: FeedKey[] }) {
  return (
    <nav aria-label="What to show" className="scroll-quiet -mx-4 overflow-x-auto px-4 md:mx-0 md:px-0">
      <ul className="flex w-max gap-2 rounded-full bg-paper p-1.5">
        {FEEDS.filter((f) => available.includes(f.key)).map((f) => {
          const on = f.key === active;
          return (
            <li key={f.key}>
              <Link
                href={f.key === "for-you" ? "/#feed" : `/?feed=${f.key}#feed`}
                aria-current={on ? "page" : undefined}
                scroll={false}
                className={`inline-flex min-h-11 items-center whitespace-nowrap rounded-full px-5 text-sm font-bold transition ${on ? "bg-ink text-white shadow-sm" : "text-ink hover:bg-white"}`}
              >
                {f.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function Fact({ path, children }: { path: string; children: React.ReactNode }) {
  return (
    <li className="flex items-center gap-2.5 text-sm font-semibold text-ink">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-paper text-cobalt">
        <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={path} /></svg>
      </span>
      {children}
    </li>
  );
}

export default async function HomePage({ searchParams }: { searchParams: Promise<{ feed?: string }> }) {
  const sp = await searchParams;
  const recentSlugs = await readRecentSlugs();
  const [covers, pricing, support, showcase, kits, recent, deals] = await Promise.all([
    departmentCovers(STOREFRONT_CATEGORIES.map((c) => c.slug)).catch(() => new Map<string, DepartmentCover>()),
    getPricingPolicy(db).catch(() => null),
    getSupportPolicy(db).catch(() => null),
    showcaseSlugs(5).then((slugs) => cardsForSlugs(db, slugs)).catch(() => [] as CardProduct[]),
    storefrontKits(db, { take: 8 }).catch(() => [] as KitView[]),
    cardsForSlugs(db, recentSlugs.slice(0, 6)),
    feedPage("deals", 1, []).catch(() => ({ items: [] as CardProduct[], done: true })),
  ]);
  // The Deals tab only appears when there are real markdowns to show.
  const available: FeedKey[] = FEEDS.map((f) => f.key).filter((k) => k !== "deals" || deals.items.length > 0);
  const feed: FeedKey = isFeed(sp.feed) && available.includes(sp.feed) ? sp.feed : "for-you";
  const first = feed === "deals" ? deals : await feedPage(feed, 1, recentSlugs).catch(() => ({ items: [] as CardProduct[], done: true }));
  const items = first.items;
  const more = FEEDS.find((f) => f.key === feed)!;

  const departments = STOREFRONT_CATEGORIES.flatMap((c) => {
    const cover = covers.get(c.slug);
    return cover && isListedDepartment(cover) ? [{ ...c, cover }] : [];
  });
  const total = departments.reduce((n, d) => n + d.cover.count, 0);
  const pile = showcase.filter((p) => p.image);
  // The gift guide banner shows from mid-November to Christmas Eve (Chicago time).
  const chicago = new Date(new Date().toLocaleString("en-US", { timeZone: "America/Chicago" }));
  const giftSeason = (chicago.getMonth() === 10 && chicago.getDate() >= 15) || (chicago.getMonth() === 11 && chicago.getDate() <= 24);
  const newToday = await db.product.count({ where: { ...sellableProductWhere(), createdAt: { gte: new Date(Date.now() - 86_400_000) } } }).catch(() => 0);
  const freeOver = pricing && pricing.freeShippingThresholdCents > 0 ? pricing.freeShippingThresholdCents : null;
  const catalogLine = total > 0
    ? `${total.toLocaleString("en-US")} products across ${departments.length} departments${freeOver ? `, with free US shipping on orders over ${roundMoney(freeOver)}` : ""}.`
    : "Our catalogue is being prepared. Check back shortly.";

  return (
    <div className="space-y-10 md:space-y-14">
      <section className="on-dark relative isolate overflow-hidden rounded-[32px] bg-cobalt text-white">
        <div className={`grid items-center gap-7 px-6 pb-10 pt-8 sm:px-10 md:gap-8 md:py-14 lg:px-14 ${pile.length >= 3 ? "md:grid-cols-[1.05fr_1fr]" : ""}`}>
          <div>
            <h1 className="type-wide max-w-[12ch] text-[clamp(2.1rem,7.4vw,5rem)]">{brand.tagline}</h1>
            {newToday >= 10 ? (
              <p className="mt-5 inline-flex items-center gap-2 rounded-full bg-white/12 px-3 py-1.5 text-sm font-bold text-white">
                <span aria-hidden="true" className="h-2 w-2 rounded-full bg-volt" />{newToday.toLocaleString("en-US")} new in the last 24 hours
              </p>
            ) : null}
            <p className="mt-4 max-w-md text-base leading-relaxed text-white/85 sm:text-lg">{catalogLine}</p>
            <div className="mt-6 flex flex-wrap gap-2.5 sm:mt-7 sm:gap-3">
              <Link href="/smash" className="inline-flex min-h-12 items-center gap-2 rounded-full bg-volt px-6 font-extrabold text-ink sm:px-7 transition hover:brightness-105 active:scale-95">
                <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M13 2 4.5 13.5H11L10 22l8.5-11.5H12L13 2Z" fill="currentColor" /></svg>
                Smash or pass
              </Link>
              <Link href="#feed" className="inline-flex min-h-12 items-center rounded-full px-5 font-bold text-white ring-2 ring-inset ring-white/50 transition hover:bg-white/10 active:scale-95 sm:px-6">
                Browse
              </Link>
            </div>
          </div>
          {pile.length >= 3 ? <DeckTeaser items={pile} /> : null}
        </div>
      </section>

      {departments.length > 0 ? (
        <section aria-labelledby="departments-heading">
          <h2 id="departments-heading" className="sr-only">Departments</h2>
          <DepartmentStrip departments={departments} />
        </section>
      ) : null}

      {giftSeason ? (
        <Link href="/gifts" className="group flex items-center justify-between gap-4 rounded-[28px] bg-volt px-6 py-5 text-ink transition active:scale-[.99]">
          <span>
            <span className="type-wide block text-[1.5rem] leading-none sm:text-[1.9rem]">The gift guide</span>
            <span className="mt-1.5 block text-sm text-ink/75">Stocking stuffers, gamers, pet people and more.</span>
          </span>
          <span aria-hidden="true" className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-ink text-2xl text-volt transition group-hover:scale-110">🎁</span>
        </Link>
      ) : null}

      <Link href="/spin" className="on-dark group flex items-center justify-between gap-4 rounded-[28px] bg-ink px-6 py-5 text-white hover:bg-cobalt">
        <span>
          <span className="type-wide block text-[1.5rem] leading-none sm:text-[1.9rem]">Spin for up to 15% off</span>
          <span className="mt-1.5 block text-sm text-white/75">One free spin every day. Every spin wins a code.</span>
        </span>
        <span aria-hidden="true" className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-volt text-2xl font-black text-ink transition group-hover:rotate-90">%</span>
      </Link>

      <section id="feed" aria-labelledby="feed-heading" className="scroll-mt-40">
        <h2 id="feed-heading" className="sr-only">{more.label}</h2>
        <FeedTabs active={feed} available={available} />
        {items.length === 0 ? (
          <p className="mt-6 rounded-2xl bg-paper p-6 text-sm text-ink/70">Nothing to show here yet. Try another tab or browse <Link href="/shop" className="font-semibold text-cobalt underline">all products</Link>.</p>
        ) : (
          <ul className="mt-6 grid grid-cols-2 gap-x-3 gap-y-7 sm:grid-cols-3 md:gap-x-5 lg:grid-cols-4 xl:grid-cols-6">
            {items.map((p) => (
              <li key={p.slug}><ProductCard p={p} morph /></li>
            ))}
          </ul>
        )}
        {items.length > 0 ? (
          <FeedMore key={feed} feed={feed} startDone={first.done} moreHref={more.more} moreLabel={`See all ${more.label === "For you" ? "products" : more.label.toLowerCase()} in the shop`} />
        ) : null}
      </section>

      {kits.length > 0 ? (
        <section aria-labelledby="kits-heading">
          <SectionHead id="kits-heading" title="Kits" href="/kits" linkText="All kits" />
          <p className="-mt-1 mb-5 max-w-xl text-sm text-ink/70">Sets of things that go together. Add a whole kit in one tap.</p>
          <ul className="scroll-quiet -mx-4 flex snap-x scroll-px-4 gap-4 overflow-x-auto px-4 pb-2 md:mx-0 md:grid md:grid-cols-4 md:overflow-visible md:px-0">
            {kits.map((k) => (
              <li key={k.slug} className="w-56 shrink-0 snap-start md:w-auto"><KitCard kit={k} /></li>
            ))}
          </ul>
        </section>
      ) : null}

      {recent.length > 0 ? (
        <section aria-labelledby="recent-heading">
          <SectionHead id="recent-heading" title="Recently viewed" />
          <ul className="scroll-quiet -mx-4 flex snap-x scroll-px-4 gap-4 overflow-x-auto px-4 pb-2 md:mx-0 md:grid md:grid-cols-6 md:overflow-visible md:px-0">
            {recent.map((p) => (
              <li key={p.slug} className="w-40 shrink-0 snap-start md:w-auto"><ProductCard p={p} /></li>
            ))}
          </ul>
        </section>
      ) : null}

      <ul aria-label="Shopping with us" className="grid gap-4 rounded-[28px] bg-paper p-6 sm:grid-cols-3">
        {freeOver ? <Fact path="M3 7h11v9H3zM14 10h4l3 3v3h-7M7 19.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Zm10 0a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z">Free shipping on orders over {roundMoney(freeOver)}</Fact> : null}
        {support && support.returnWindowDays > 0 ? <Fact path="M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4">{support.returnWindowDays}-day returns</Fact> : null}
        <Fact path="M6 11V8a6 6 0 1 1 12 0v3M5 11h14v10H5z">Secure checkout with Stripe</Fact>
      </ul>
    </div>
  );
}
