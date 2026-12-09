import Link from "next/link";
import { money } from "@/lib/format";
import { ProductImage } from "@/components/ProductImage";
import type { KitView } from "@/lib/kits/queries";

/** Four item photos in a 2x2 mosaic: the kit reads as a set before any text. */
export function KitMosaic({ kit, rounded = "rounded-[28px]" }: { kit: KitView; rounded?: string }) {
  const tiles = kit.items.slice(0, 4);
  return (
    <span className={`grid aspect-square grid-cols-2 gap-1.5 overflow-hidden bg-paper p-1.5 ${rounded}`}>
      {tiles.map((i) => (
        <span key={i.productId} className="block overflow-hidden rounded-[18px] bg-white">
          <ProductImage src={i.image} alt="" className="mix-blend-multiply" />
        </span>
      ))}
    </span>
  );
}

export function KitCard({ kit }: { kit: KitView }) {
  return (
    <Link href={`/kits/${kit.slug}`} className="group block rounded-[30px] p-1 -m-1">
      <KitMosaic kit={kit} />
      <span className="mt-3 block px-1 text-lg font-extrabold leading-tight text-ink group-hover:text-cobalt">{kit.title}</span>
      <span className="block px-1 text-sm text-ink/70">
        {kit.items.length} items, {money(kit.totalCents)} together
      </span>
    </Link>
  );
}
