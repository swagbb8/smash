import type { Metadata } from "next";
import { deckPage, parseDeckMode, type DeckMode } from "@/lib/storefront/deck";
import { feedPage } from "@/lib/storefront/home-feed";
import { readRecentSlugs } from "@/lib/storefront/recent-server";
import { STOREFRONT_CATEGORIES } from "@/config/categories";
import { departmentCovers } from "@/lib/storefront/department-covers";
import { SmashDeck } from "@/components/SmashDeck";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Smash or pass", description: "Swipe through the store. Smash what you love, pass on the rest." };

export default async function SmashPage({ searchParams }: { searchParams: Promise<{ mode?: string }> }) {
  const covers = await departmentCovers(STOREFRONT_CATEGORIES.map((c) => c.slug)).catch(() => null);
  const departments = covers && covers.size > 0 ? STOREFRONT_CATEGORIES.filter((c) => (covers.get(c.slug)?.count ?? 0) > 0) : [...STOREFRONT_CATEGORIES];
  const hasDeals = await feedPage("deals", 1, []).then((r) => r.items.length > 0).catch(() => false);
  const asked = parseDeckMode((await searchParams).mode, departments.map((d) => d.slug));
  const mode: DeckMode = asked === "deals" && !hasDeals ? "for-you" : asked;
  const modes: { key: DeckMode; label: string }[] = [
    { key: "for-you", label: "For you" },
    { key: "under-25", label: "Under $25" },
    ...(hasDeals ? [{ key: "deals" as DeckMode, label: "Deals" }] : []),
    ...departments.map((d) => ({ key: `dept:${d.slug}` as DeckMode, label: d.name })),
  ];
  const first = await deckPage(1, mode === "for-you" ? await readRecentSlugs() : [], mode).catch(() => ({ items: [], next: 1 }));
  return <SmashDeck key={mode} initial={first.items} nextPage={first.next} mode={mode} modes={modes} />;
}
