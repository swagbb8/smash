import type { Metadata } from "next";
import Link from "next/link";
import { db } from "@/lib/db";
import { storefrontKits } from "@/lib/kits/queries";
import { KitCard } from "@/components/KitCard";

// Kits change with stock, so the page is rendered per request (and the database is not available at build time).
export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Kits", description: "Sets of products that go together, ready to add in one tap." };

export default async function KitsPage() {
  const kits = await storefrontKits(db);
  return (
    <div className="space-y-8">
      <div className="max-w-2xl">
        <h1 className="type-wide text-[2.2rem] md:text-[3rem]">Kits</h1>
        <p className="mt-3 text-base text-ink/75">
          Sets of things that go together. Add a whole kit in one tap, then swap sizes or drop anything you already have in your cart.
        </p>
      </div>
      {kits.length === 0 ? (
        <p className="rounded-2xl bg-paper p-6 text-sm text-ink/70">
          Kits are put together from what is in stock, and none are complete right now. <Link href="/shop" className="font-semibold text-cobalt underline">Browse all products</Link>.
        </p>
      ) : (
        <ul className="grid grid-cols-2 gap-x-4 gap-y-8 md:grid-cols-3 lg:grid-cols-4">
          {kits.map((k) => (
            <li key={k.slug}><KitCard kit={k} /></li>
          ))}
        </ul>
      )}
    </div>
  );
}
