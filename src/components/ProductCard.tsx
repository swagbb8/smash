import Link from "next/link";
import { money } from "@/lib/format";

export interface CardProduct {
  slug: string;
  title: string;
  brand: string | null;
  image?: string;
  priceCents: number;
  compareAtCents: number | null;
  rating: number | null;
  reviewCount: number;
}

export function ProductCard({ p }: { p: CardProduct }) {
  return (
    <Link href={`/product/${p.slug}`} className="group flex flex-col overflow-hidden rounded-xl border bg-white transition hover:shadow-lg">
      <div className="aspect-square bg-neutral-100">
        {p.image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={p.image} alt={p.title} loading="lazy" className="h-full w-full object-cover transition group-hover:scale-105" />
        ) : null}
      </div>
      <div className="flex flex-1 flex-col gap-1 p-3">
        {p.brand ? <span className="text-xs uppercase tracking-wide text-neutral-500">{p.brand}</span> : null}
        <h3 className="line-clamp-2 text-sm font-medium">{p.title}</h3>
        <div className="mt-auto flex items-baseline gap-2">
          <span className="font-bold" style={{ color: "var(--brand-primary)" }}>{money(p.priceCents)}</span>
          {p.compareAtCents && p.compareAtCents > p.priceCents ? (
            <span className="text-xs text-neutral-400 line-through">{money(p.compareAtCents)}</span>
          ) : null}
        </div>
        {p.rating !== null ? (
          <span className="text-xs text-neutral-600">★ {p.rating.toFixed(1)} ({p.reviewCount})</span>
        ) : null}
      </div>
    </Link>
  );
}
