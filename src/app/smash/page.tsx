import type { Metadata } from "next";
import { deckPage } from "@/lib/storefront/deck";
import { readRecentSlugs } from "@/lib/storefront/recent-server";
import { SmashDeck } from "@/components/SmashDeck";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Smash or pass", description: "Swipe through the store. Smash what you love, pass on the rest." };

export default async function SmashPage() {
  const first = await deckPage(1, await readRecentSlugs()).catch(() => ({ items: [], next: 1 }));
  return <SmashDeck initial={first.items} nextPage={first.next} />;
}
