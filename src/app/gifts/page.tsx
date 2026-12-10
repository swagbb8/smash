import type { Metadata } from "next";
import Link from "next/link";
import { queryProducts, type ProductQuery } from "@/lib/storefront/search";
import { ProductCard } from "@/components/ProductCard";
import { shopHref, readShopParams } from "@/lib/storefront/shop-params";

export const revalidate = 600;
export const metadata: Metadata = { title: "Gift guide", description: "Gift ideas from across the store: stocking stuffers, gamers, pet people, car people and more." };

// Each shelf is a live search of the catalogue, so it fills itself as new products arrive.
const SHELVES: { title: string; blurb: string; q: ProductQuery; link: Record<string, string> }[] = [
  { title: "Stocking stuffers under $15", blurb: "Small, fun and easy to say yes to.", q: { maxPrice: 1500 }, link: { max: "15" } },
  { title: "Tech under $30", blurb: "Chargers, gadgets and little upgrades.", q: { category: "electronics", maxPrice: 3000 }, link: { category: "electronics", max: "30" } },
  { title: "For the pet people", blurb: "Beds, toys and gear for their best friend.", q: { category: "pet-supplies" }, link: { category: "pet-supplies" } },
  { title: "Glow up their setup", blurb: "RGB lights and desk upgrades for gamers.", q: { q: "rgb" }, link: { q: "rgb" } },
  { title: "For the car people", blurb: "Interior upgrades, organisers and tools.", q: { category: "automotive" }, link: { category: "automotive" } },
  { title: "Self-care night in", blurb: "Beauty and pampering picks.", q: { category: "beauty" }, link: { category: "beauty" } },
  { title: "Cozy lighting", blurb: "Lamps and lights that change a room.", q: { q: "lamp" }, link: { q: "lamp" } },
  { title: "Wireless everything", blurb: "Bluetooth speakers, earbuds and more.", q: { q: "bluetooth" }, link: { q: "bluetooth" } },
  { title: "For the gym rat", blurb: "Training gear that gets used.", q: { category: "fitness-equipment" }, link: { category: "fitness-equipment" } },
];

export default async function GiftsPage() {
  const shelves = await Promise.all(SHELVES.map(async (s) => {
    const r = await queryProducts({ ...s.q, sort: "trending", page: 1, pageSize: 12 }).catch(() => null);
    return { ...s, items: r?.items ?? [], total: r?.total ?? 0 };
  }));
  const base = readShopParams(() => undefined);
  return (
    <div className="space-y-10">
      <section className="on-dark relative overflow-hidden rounded-[32px] bg-ink px-6 py-8 text-white md:px-12 md:py-12">
        <h1 className="type-wide max-w-[14ch] text-[clamp(2.2rem,8vw,4.4rem)] leading-[0.95]">Gifts they&apos;ll actually use</h1>
        <p className="mt-4 max-w-lg text-base text-white/80">Ideas from across the store, sorted by who you&apos;re buying for. Every shelf updates as new products land.</p>
        <p className="mt-5 inline-flex max-w-lg items-start gap-2 rounded-2xl bg-white/10 px-4 py-3 text-sm text-white/90">
          <span aria-hidden="true">📦</span>
          <span>Most items ship from overseas and take one to three weeks. Each product page shows its estimated arrival date, so check it before you order for a date.</span>
        </p>
        <div className="mt-6 flex flex-wrap gap-2.5">
          <Link href="/smash?mode=under-25" className="inline-flex min-h-12 items-center gap-2 rounded-full bg-volt px-6 font-extrabold text-ink transition active:scale-95">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M13 2 4.5 13.5H11L10 22l8.5-11.5H12L13 2Z" fill="currentColor" /></svg>
            Swipe gifts under $25
          </Link>
          <Link href="/kits" className="inline-flex min-h-12 items-center rounded-full px-5 font-bold text-white ring-2 ring-inset ring-white/40 transition hover:bg-white/10 active:scale-95">Gift a kit</Link>
        </div>
      </section>

      {shelves.filter((s) => s.items.length >= 4).map((s) => {
        const id = `shelf-${s.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
        return (
          <section key={s.title} aria-labelledby={id}>
            <div className="mb-4 flex items-end justify-between gap-3">
              <div>
                <h2 id={id} className="type-wide text-[1.45rem] md:text-[1.8rem]">{s.title}</h2>
                <p className="mt-0.5 text-sm text-ink/65">{s.blurb}</p>
              </div>
              <Link href={shopHref(base, s.link)} className="inline-flex min-h-11 shrink-0 items-center rounded-full bg-paper px-4 text-sm font-bold text-ink hover:bg-line">
                See all {s.total.toLocaleString("en-US")}
              </Link>
            </div>
            <ul className="scroll-quiet -mx-4 flex snap-x gap-3 overflow-x-auto px-4 pb-2 md:mx-0 md:px-0">
              {s.items.map((c) => (
                <li key={c.id} className="w-[44vw] max-w-[13.5rem] shrink-0 snap-start"><ProductCard p={c} /></li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
