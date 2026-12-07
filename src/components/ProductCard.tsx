import Link from "next/link";
import { money } from "@/lib/format";
import { ProductImage } from "@/components/ProductImage";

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
  const onSale = p.compareAtCents !== null && p.compareAtCents > p.priceCents;
  return (
    <Link href={`/product/${p.slug}`} className="group flex h-full flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white transition hover:border-neutral-400 hover:shadow-md">
      <div className="relative aspect-square overflow-hidden bg-neutral-100">
        <ProductImage src={p.image} alt={p.title} className="transition duration-300 group-hover:scale-105" />
      </div>
      <div className="flex flex-1 flex-col gap-1 p-3 sm:p-4">
        {p.brand ? <span className="text-xs font-medium uppercase tracking-wide text-neutral-600">{p.brand}</span> : null}
        <h3 className="line-clamp-2 text-sm font-medium leading-snug text-neutral-900">{p.title}</h3>
        {p.rating !== null ? (
          <span className="text-xs text-neutral-700">★ {p.rating.toFixed(1)} <span className="text-neutral-600">({p.reviewCount})</span></span>
        ) : null}
        <div className="mt-auto flex flex-wrap items-baseline gap-x-2 pt-1">
          <span className="font-bold text-neutral-900">{money(p.priceCents)}</span>
          {onSale ? (
            <span className="text-xs text-neutral-600 line-through"><span className="sr-only">Was </span>{money(p.compareAtCents!)}</span>
          ) : null}
        </div>
      </div>
    </Link>
  );
}
