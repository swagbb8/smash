import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { readPicks } from "@/lib/storefront/picks";
import { cardsForSlugs } from "@/lib/storefront/recommendations";
import { ProductCard } from "@/components/ProductCard";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ code: string }> }): Promise<Metadata> {
  const p = await readPicks(db, (await params).code);
  return { title: p ? `${p.slugs.length} smashes` : "Smashes", description: "Things someone smashed on SMASH. Swipe your own.", robots: { index: false } };
}

export default async function PicksPage({ params }: { params: Promise<{ code: string }> }) {
  const picks = await readPicks(db, (await params).code);
  if (!picks) notFound();
  // Items that stopped selling drop out of the shared list on their own.
  const cards = await cardsForSlugs(db, picks.slugs);
  return (
    <div className="space-y-6">
      <div className="on-dark overflow-hidden rounded-[28px] bg-ink px-6 py-7 text-white md:px-10 md:py-10">
        <p className="text-sm font-semibold text-volt">Shared with you</p>
        <h1 className="type-wide mt-1 text-[2.2rem] leading-none md:text-[3.4rem]">{cards.length} smashes</h1>
        <p className="mt-3 max-w-md text-sm text-white/75">Someone swiped through SMASH and smashed these. Tap the heart on anything you like too.</p>
        <Link href="/smash" className="mt-5 inline-flex min-h-12 items-center gap-2 rounded-full bg-volt px-6 font-extrabold text-ink transition active:scale-95">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M13 2 4.5 13.5H11L10 22l8.5-11.5H12L13 2Z" fill="currentColor" /></svg>
          Swipe your own
        </Link>
      </div>
      {cards.length === 0 ? (
        <p className="rounded-[28px] bg-paper p-8 text-center text-sm text-ink/75">These items aren&apos;t available any more. <Link href="/smash" className="font-bold text-cobalt underline">Swipe what&apos;s new</Link></p>
      ) : (
        <ul className="grid grid-cols-2 gap-x-3 gap-y-7 sm:gap-x-4 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {cards.map((c) => <li key={c.slug}><ProductCard p={c} morph /></li>)}
        </ul>
      )}
    </div>
  );
}
