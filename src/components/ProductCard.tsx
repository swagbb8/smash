import Link from "next/link";
import { ViewTransition } from "react";
import { money } from "@/lib/format";
import { ProductImage } from "@/components/ProductImage";
import { HeartButton } from "@/components/Saved";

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

/** morph: the photo flies into the product page when tapped. Only one card per product on a page may set it. */
export function ProductCard({ p, morph = false }: { p: CardProduct; morph?: boolean }) {
  const onSale = p.compareAtCents !== null && p.compareAtCents > p.priceCents;
  const off = onSale ? Math.round((1 - p.priceCents / p.compareAtCents!) * 100) : 0;
  return (
    <div className="relative h-full">
    <Link href={`/product/${p.slug}`} className="group flex h-full flex-col rounded-[20px] p-1 -m-1 transition-transform duration-150 ease-out active:scale-[.97]">
      <div className="relative aspect-square overflow-hidden rounded-2xl bg-paper">
        {morph ? (
          <ViewTransition name={`product-${p.slug}`} share="morph" default="none">
            <ProductImage src={p.image} alt={p.title} className="mix-blend-multiply transition duration-500 group-hover:scale-[1.04]" />
          </ViewTransition>
        ) : (
          <ProductImage src={p.image} alt={p.title} className="mix-blend-multiply transition duration-500 group-hover:scale-[1.04]" />
        )}
        {onSale && off >= 1 ? (
          <span className="absolute left-2 top-2 rounded-full bg-volt px-2.5 py-1 text-xs font-extrabold text-ink">{off}% off</span>
        ) : null}
      </div>
      <div className="flex flex-1 flex-col gap-1 px-1 pt-3">
        {p.brand ? <span className="text-xs text-ink/60">{p.brand}</span> : null}
        <h3 className="line-clamp-2 text-[0.94rem] font-medium leading-snug text-ink group-hover:underline group-hover:decoration-cobalt group-hover:underline-offset-2">{p.title}</h3>
        {p.rating !== null ? (
          <span className="text-xs text-ink/70"><span aria-hidden="true" className="text-cobalt">★</span> {p.rating.toFixed(1)} <span className="text-ink/60">({p.reviewCount})</span></span>
        ) : null}
        <div className="mt-auto flex flex-wrap items-baseline gap-x-2 pt-1">
          <span className={`text-lg font-extrabold tracking-tight ${onSale ? "text-sale" : "text-ink"}`}>{money(p.priceCents)}</span>
          {onSale ? (
            <span className="text-sm text-ink/60 line-through"><span className="sr-only">Was </span>{money(p.compareAtCents!)}</span>
          ) : null}
        </div>
      </div>
    </Link>
    <HeartButton slug={p.slug} title={p.title} className="absolute right-0.5 top-0.5" />
    </div>
  );
}
