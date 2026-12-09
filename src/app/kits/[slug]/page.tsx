import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { money } from "@/lib/format";
import { storefrontKits } from "@/lib/kits/queries";
import { addKitToCartAction } from "@/app/actions";
import { KitMosaic } from "@/components/KitCard";
import { ProductImage } from "@/components/ProductImage";

const SLUG = /^[a-z0-9-]{1,80}$/;

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  if (!SLUG.test(slug)) return {};
  const [kit] = await storefrontKits(db, { slug });
  return kit ? { title: kit.title, description: kit.description } : {};
}

export default async function KitPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!SLUG.test(slug)) notFound();
  const [kit] = await storefrontKits(db, { slug });
  if (!kit) notFound();

  return (
    <form action={addKitToCartAction} className="space-y-10">
      <input type="hidden" name="kit" value={kit.slug} />
      <nav aria-label="Breadcrumb" className="text-sm text-ink/70">
        <Link href="/" className="inline-flex min-h-11 items-center hover:underline">Home</Link>
        <span aria-hidden="true" className="px-2">/</span>
        <Link href="/kits" className="inline-flex min-h-11 items-center hover:underline">Kits</Link>
      </nav>

      <section className="grid items-start gap-8 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] md:gap-12">
        <KitMosaic kit={kit} rounded="rounded-[32px]" />
        <div className="md:pt-4">
          <h1 className="type-wide text-[2.4rem] md:text-[3.4rem]">{kit.title}</h1>
          <p className="mt-4 max-w-prose text-base leading-relaxed text-ink/80">{kit.description}</p>
          <p className="mt-6 text-sm text-ink/70">{kit.items.length} items together</p>
          <p className="text-4xl font-extrabold tracking-tight text-ink">{money(kit.totalCents)}</p>
          <button type="submit" className="mt-6 inline-flex min-h-13 w-full items-center justify-center rounded-full bg-cobalt px-8 text-lg font-extrabold text-white hover:brightness-110 sm:w-auto">
            Add all {kit.items.length} to cart
          </button>
          <p className="mt-3 max-w-prose text-xs text-ink/70">
            Each item is added at its own price and ships from its supplier, so they may arrive on different days. You can remove any of them in your cart.
          </p>
        </div>
      </section>

      <section aria-labelledby="kit-items-heading">
        <h2 id="kit-items-heading" className="type-wide text-[1.7rem] sm:text-[2.1rem]">In this kit</h2>
        <ul className="mt-5 divide-y divide-line border-y border-line">
          {kit.items.map((i) => (
            <li key={i.productId} className="flex gap-4 py-4">
              <Link href={`/product/${i.slug}`} className="block h-24 w-24 shrink-0 overflow-hidden rounded-2xl bg-paper">
                <ProductImage src={i.image} alt="" className="mix-blend-multiply" />
              </Link>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="text-xs font-semibold text-cobalt">{i.role}</span>
                <Link href={`/product/${i.slug}`} className="line-clamp-2 font-medium leading-snug text-ink hover:underline">{i.title}</Link>
                {i.variants.length > 1 ? (
                  <label className="mt-1 flex flex-wrap items-center gap-2 text-sm text-ink/80">
                    <span>Option</span>
                    <select name={`variant_${i.productId}`} defaultValue={i.variants[0].id} className="min-h-11 max-w-full rounded-xl border border-line bg-white px-3 text-sm">
                      {i.variants.map((v) => (
                        <option key={v.id} value={v.id}>{v.label}, {money(v.priceCents)}</option>
                      ))}
                    </select>
                  </label>
                ) : null}
              </div>
              <span className="shrink-0 font-extrabold text-ink">{money(i.variants[0].priceCents)}</span>
            </li>
          ))}
        </ul>
      </section>
    </form>
  );
}
