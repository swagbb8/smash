import type { Metadata } from "next";
import Link from "next/link";
import { db } from "@/lib/db";
import { readVisitorId } from "@/lib/visitor";
import { ProductCard } from "@/components/ProductCard";
import { savedSlugs } from "@/lib/storefront/saved";
import { cardsForSlugs } from "@/lib/storefront/recommendations";
import { SharePicks } from "@/components/SharePicks";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Saved", robots: { index: false } };

export default async function SavedPage() {
  const cards = await cardsForSlugs(db, await savedSlugs(db, await readVisitorId()));
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="type-wide text-[2.2rem] md:text-[3rem]">Saved</h1>
        <p className="mt-1 text-sm text-ink/70">{cards.length === 0 ? "Tap the heart on anything you like and it lands here." : `${cards.length} item${cards.length === 1 ? "" : "s"} you saved.`}</p>
      </div>
      {cards.length > 0 ? <SharePicks /> : null}
      </div>
      {cards.length === 0 ? (
        <div className="rounded-[28px] bg-paper p-8 text-center">
          <p className="text-base font-semibold text-ink">Nothing saved yet</p>
          <Link href="/?feed=popular#feed" className="mt-4 inline-flex min-h-12 items-center rounded-full bg-cobalt px-6 font-extrabold text-white hover:brightness-110">See what&apos;s popular</Link>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-x-4 gap-y-8 md:grid-cols-4 lg:grid-cols-5">
          {cards.map((c) => <ProductCard key={c.slug} p={c} morph />)}
        </div>
      )}
    </div>
  );
}
