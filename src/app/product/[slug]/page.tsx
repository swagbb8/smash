import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { money } from "@/lib/format";
import { currentCustomer } from "@/lib/accounts/session";
import { sellableProductWhere } from "@/lib/storefront/visibility";
import { readRecentSlugs } from "@/lib/storefront/recent-server";
import { cardsForSlugs, customersAlsoViewed } from "@/lib/storefront/recommendations";
import { deliveryEstimate, formatDeliveryDate } from "@/lib/storefront/delivery";
import { StickyBuyBar } from "@/components/StickyBuyBar";
import { BuyButton, BuyForm } from "@/components/BuyForm";
import { getPricingPolicy } from "@/lib/commerce/policy";
import { getSupportPolicy } from "@/lib/support/policy";
import { HeartButton } from "@/components/Saved";
import { productRating } from "@/lib/reviews/service";
import { PAID_ORDER_STATUSES } from "@/lib/orders/statuses";
import { ProductCard } from "@/components/ProductCard";
import { RecordProductView } from "@/components/RecordProductView";
import { SubscribeForm } from "@/components/SubscribeForm";
import { ReviewForm } from "@/components/ReviewForm";
import { ProductGallery } from "@/components/ProductGallery";
import { ProductSafetyPanel } from "@/components/ProductSafetyPanel";
import { formatDescription } from "@/lib/catalog/description";
import { stripClaims } from "@/lib/compliance/claims";
import { buildSafetyView } from "@/lib/compliance/product-page";

interface Flash { subError?: string; subscribed?: string; reviewError?: string; reviewed?: string }

export default async function ProductPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Flash> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const product = await db.product.findFirst({
    where: { slug, ...sellableProductWhere() },
    include: {
      category: true,
      variants: { where: { available: true }, orderBy: { priceCents: "asc" } },
    },
  });
  if (!product) notFound();

  const [customer, rating, reviews, recentSlugs] = await Promise.all([
    currentCustomer(db),
    productRating(db, product.id),
    db.review.findMany({ where: { productId: product.id, published: true }, orderBy: { createdAt: "desc" }, take: 20 }),
    readRecentSlugs(),
  ]);

  // A review needs a paid order line for this product that has no review yet.
  const lines = customer
    ? await db.orderItem.findMany({
        where: { productId: product.id, order: { customerId: customer.id, status: { in: [...PAID_ORDER_STATUSES] } } },
        select: { id: true },
      })
    : [];
  const reviewedLines = lines.length ? await db.review.count({ where: { orderItemId: { in: lines.map((l) => l.id) } } }) : 0;
  const canReview = lines.length > reviewedLines;

  const [listingTimes, kitLink, pricing, support] = await Promise.all([
    db.supplierListing.findMany({ where: { productId: product.id, status: "PUBLISHED" }, select: { deliveryDaysMax: true } }),
    db.kitItem.findFirst({
      where: { productId: product.id, kit: { published: true, hiddenByOwner: false } },
      select: { kit: { select: { slug: true, title: true, items: { orderBy: { position: "asc" }, select: { product: { select: { slug: true } } } } } } },
    }),
    getPricingPolicy(db).catch(() => null),
    getSupportPolicy(db).catch(() => null),
  ]);
  // The slowest supplier quote is used, so the date shown is the later, safer one.
  const maxDays = listingTimes.reduce<number | null>((m, l) => (l.deliveryDaysMax == null ? m : Math.max(m ?? 0, l.deliveryDaysMax)), null);
  const delivery = deliveryEstimate(maxDays);
  const goesWith = kitLink ? await cardsForSlugs(db, kitLink.kit.items.map((i) => i.product.slug), { slug: product.slug, productId: product.id }) : [];

  const also = await customersAlsoViewed(db, {
    productId: product.id,
    slug: product.slug,
    categoryId: product.categoryId,
    recentSlugs,
    limit: 4,
  });
  // Variants are ordered by price, so the first one is the lowest price on offer.
  const first = product.variants[0];
  const pricesDiffer = product.variants.some((v) => v.priceCents !== first?.priceCents);
  const images = product.imageUrls.filter((u) => u.startsWith("https://")).slice(0, 8);
  const onSale = !!first && first.compareAtCents !== null && first.compareAtCents > first.priceCents;
  const offPct = onSale ? Math.round((1 - first!.priceCents / first!.compareAtCents!) * 100) : 0;
  // Descriptions are shown through the claims filter; disease-claim sentences never reach the page. The supplier's
  // HTML is first turned into readable sentences and a short spec list (seller-only fields dropped).
  const formatted = formatDescription(product.description, { title: product.title });
  const titleKey = product.title.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const aboutLines = formatted.paragraphs
    .map((p) => stripClaims(p).text.trim())
    .filter((l) => l && l.toLowerCase().replace(/[^a-z0-9]+/g, "") !== titleKey);
  const specRows = formatted.specs.map(([k, v]) => [k, stripClaims(v).text.trim()] as const).filter(([, v]) => v);
  const fallbackDescription = aboutLines.length || specRows.length ? "shown" : buildSafetyView(product).description;
  // A description that only repeats the product name adds nothing, so the section is left out.
  const safeDescription = fallbackDescription && fallbackDescription.toLowerCase().replace(/[^a-z0-9]+/g, "") === titleKey ? "" : fallbackDescription;

  return (
    <article className="space-y-12 pb-24 md:pb-0">
      <nav aria-label="Breadcrumb" className="-mb-8">
        <ol className="flex flex-wrap items-center text-sm text-ink/65">
          <li className="flex items-center"><Link href="/" className="inline-flex min-h-11 min-w-11 items-center justify-center hover:text-ink hover:underline">Home</Link></li>
          {product.category ? (
            <li className="flex items-center">
              <span aria-hidden="true" className="px-1">/</span>
              <Link href={`/shop?category=${product.category.slug}`} className="inline-flex min-h-11 min-w-11 items-center hover:text-ink hover:underline">{product.category.name}</Link>
            </li>
          ) : null}
          <li className="flex min-w-0 items-center">
            <span aria-hidden="true" className="px-1">/</span>
            <span aria-current="page" className="min-w-0 truncate py-2 text-ink">{product.title}</span>
          </li>
        </ol>
      </nav>

      <div className="grid gap-8 md:grid-cols-2 md:gap-12">
        <ProductGallery images={images} title={product.title}>
          {onSale && offPct >= 1 ? <span className="absolute left-4 top-4 rounded-full bg-volt px-3 py-1.5 text-sm font-extrabold text-ink">{offPct}% off</span> : null}
          <HeartButton slug={product.slug} title={product.title} className="absolute right-2.5 top-2.5" />
        </ProductGallery>

        <div className="space-y-6">
          <header className="space-y-2">
            {product.brand ? <p className="text-sm font-semibold text-cobalt">{product.brand}</p> : null}
            <h1 className="text-[1.6rem] font-extrabold leading-tight tracking-tight text-ink md:text-[2rem]">{product.title}</h1>
            {rating.average !== null ? (
              <a href="#reviews-heading" className="inline-flex min-h-11 items-center gap-1.5 text-sm text-ink">
                <span aria-hidden="true" className="text-cobalt">★</span>
                <span aria-label={`Rated ${rating.average.toFixed(1)} out of 5`} className="font-bold">{rating.average.toFixed(1)}</span>
                <span className="text-ink/65 underline decoration-ink/25 underline-offset-2">{rating.count} verified {rating.count === 1 ? "review" : "reviews"}</span>
              </a>
            ) : (
              <p className="text-sm text-ink/60">No reviews yet</p>
            )}
            {canReview ? (
              <a href="#reviews-heading" className="inline-flex min-h-11 items-center rounded-full bg-volt px-4 text-sm font-bold text-ink">You bought this. Rate it</a>
            ) : null}
          </header>

          {first ? (
            <div className="flex flex-wrap items-baseline gap-x-3">
              <p className={`text-[2.2rem] font-extrabold leading-none tracking-tight ${onSale ? "text-sale" : "text-ink"}`}>{pricesDiffer ? <span className="text-lg font-bold">From </span> : null}{money(first.priceCents)}</p>
              {onSale ? (
                <p className="text-base text-ink/55 line-through"><span className="sr-only">Was </span>{money(first.compareAtCents!)}</p>
              ) : null}
            </div>
          ) : (
            <p className="text-lg font-semibold text-ink/80">Currently unavailable</p>
          )}

          {product.variants.length > 0 ? (
            <BuyForm>
              {product.variants.length === 1 ? (
                <input type="hidden" name="variantId" value={product.variants[0].id} />
              ) : product.variants.length <= 12 ? (
                <fieldset>
                  <legend className="text-sm font-bold text-ink">Option</legend>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {product.variants.map((v, i) => (
                      <label key={v.id} className="cursor-pointer">
                        <input type="radio" name="variantId" value={v.id} defaultChecked={i === 0} className="peer sr-only" />
                        <span className="inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold text-ink ring-2 ring-inset ring-line transition hover:ring-ink/40 peer-checked:bg-ink peer-checked:text-white peer-checked:ring-ink peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-cobalt">
                          {v.optionLabel}{pricesDiffer ? <span className="font-normal opacity-75">{money(v.priceCents)}</span> : null}
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              ) : (
                <label className="block text-sm font-bold text-ink">
                  Option
                  <select name="variantId" className="mt-2 h-12 w-full rounded-xl border-2 border-line bg-white px-3 text-base font-normal">
                    {product.variants.map((v) => (
                      <option key={v.id} value={v.id}>{v.optionLabel}, {money(v.priceCents)}</option>
                    ))}
                  </select>
                </label>
              )}
              <div className="flex items-end gap-3">
                <label className="block text-sm font-bold text-ink">
                  Qty
                  <input name="quantity" type="number" inputMode="numeric" min={1} max={20} defaultValue={1} className="mt-2 h-14 w-20 rounded-xl border-2 border-line bg-white px-3 text-center text-base font-semibold" />
                </label>
                <BuyButton />
              </div>
            </BuyForm>
          ) : (
            <p className="rounded-2xl bg-paper p-4 text-sm text-ink/80">This item can&apos;t be ordered right now.</p>
          )}

          {product.variants.length > 0 ? (
            <ul className="divide-y divide-line rounded-2xl border border-line text-sm">
              {delivery ? (
                <li className="flex gap-3 px-4 py-3">
                  <span aria-hidden="true" className="text-lg leading-5">📦</span>
                  <span><span className="font-bold text-ink">Arrives by {formatDeliveryDate(delivery.by)}</span><span className="block text-ink/65">Estimate from the supplier&apos;s shipping time. Not a guarantee.</span></span>
                </li>
              ) : null}
              {pricing && pricing.freeShippingThresholdCents > 0 ? (
                <li className="flex gap-3 px-4 py-3">
                  <span aria-hidden="true" className="text-lg leading-5">🚚</span>
                  <span className="text-ink/80"><span className="font-bold text-ink">Free shipping on orders over {money(pricing.freeShippingThresholdCents)}.</span> Shipping for smaller orders shows in your cart.</span>
                </li>
              ) : null}
              {support && support.returnWindowDays > 0 ? (
                <li className="flex gap-3 px-4 py-3">
                  <span aria-hidden="true" className="text-lg leading-5">↩</span>
                  <span className="text-ink/80"><Link href="/policies/returns" className="font-bold text-ink underline decoration-ink/25 underline-offset-2">Returns</Link> within {support.returnWindowDays} days of your order.</span>
                </li>
              ) : null}
            </ul>
          ) : null}

          {product.variants.length > 0 ? (
            <div className="space-y-2">
              {sp.subError ? <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{sp.subError}</p> : null}
              {sp.subscribed ? <p className="rounded-lg bg-green-50 p-3 text-sm text-green-900">Subscription saved. Manage it in your account.</p> : null}
              {customer ? (
                <>
                  <SubscribeForm slug={product.slug} variants={product.variants.map((v) => ({ id: v.id, optionLabel: v.optionLabel, priceCents: v.priceCents }))} />
                  <p className="text-xs text-neutral-700">Renewals are not charged yet: live subscription billing needs the store owner&apos;s approval.</p>
                </>
              ) : (
                <p className="text-sm"><Link className="underline" href="/account">Sign in</Link> to subscribe and save on this product.</p>
              )}
            </div>
          ) : null}
        </div>
      </div>

      {aboutLines.length || specRows.length ? (
        <section aria-labelledby="description-heading" className="grid gap-8 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
          <div className="max-w-prose">
            <h2 id="description-heading" className="type-wide text-[1.6rem]">About this item</h2>
            {aboutLines.length > 1 ? (
              <ul className="mt-4 space-y-2.5 leading-relaxed text-ink/85">
                {aboutLines.map((l, i) => (
                  <li key={i} className="flex gap-3"><span aria-hidden="true" className="mt-2.5 h-1.5 w-1.5 shrink-0 rounded-full bg-cobalt" />{l}</li>
                ))}
              </ul>
            ) : aboutLines.length === 1 ? (
              <p className="mt-4 leading-relaxed text-ink/85">{aboutLines[0]}</p>
            ) : (
              <p className="mt-4 leading-relaxed text-ink/70">See the details for sizes and materials.</p>
            )}
          </div>
          {specRows.length ? (
            <div>
              <h3 className="text-base font-bold">Details</h3>
              <dl className="mt-3 divide-y divide-line overflow-hidden rounded-2xl border border-line text-sm">
                {specRows.map(([k, v]) => (
                  <div key={k} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-3 px-4 py-2.5">
                    <dt className="text-ink/65">{k}</dt>
                    <dd className="font-medium text-ink">{v}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ) : null}
        </section>
      ) : safeDescription && safeDescription !== "shown" ? (
        <section aria-labelledby="description-heading" className="max-w-3xl">
          <h2 id="description-heading" className="type-wide text-[1.6rem]">About this item</h2>
          <p className="mt-3 whitespace-pre-line leading-relaxed text-ink/85">{safeDescription}</p>
        </section>
      ) : null}

      {goesWith.length > 0 && kitLink ? (
        <section aria-labelledby="goes-heading" className="rounded-[28px] bg-paper p-5 md:p-7">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 id="goes-heading" className="type-wide text-[1.6rem]">Goes with this</h2>
              <p className="mt-1 text-sm text-ink/70">From the {kitLink.kit.title}</p>
            </div>
            <Link href={`/kits/${kitLink.kit.slug}`} className="inline-flex min-h-11 items-center rounded-full bg-volt px-5 text-sm font-extrabold text-ink hover:brightness-105">Get the whole kit</Link>
          </div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-8 md:grid-cols-4">
            {goesWith.slice(0, 4).map((c) => <ProductCard key={c.slug} p={c} />)}
          </div>
        </section>
      ) : null}

      <ProductSafetyPanel product={product} />

      <section aria-labelledby="reviews-heading" className="scroll-mt-44 border-t border-line pt-10">
        <h2 id="reviews-heading" className="type-wide text-[1.6rem]">Reviews</h2>
        <p className="mt-1 text-sm text-ink/65">Only customers who bought this item can review it.</p>
        {sp.reviewed ? <p className="mt-4 rounded-lg bg-green-50 p-3 text-sm text-green-900">Thank you. Your review is published.</p> : null}
        {sp.reviewError ? <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">{sp.reviewError}</p> : null}
        {canReview ? <div className="mt-4 max-w-xl"><ReviewForm slug={product.slug} /></div> : null}
        {reviews.length === 0 ? (
          <p className="mt-4 rounded-2xl bg-paper p-5 text-sm text-ink/75">No reviews yet. Buy it and be the first to rate it.</p>
        ) : (
          <ul className="mt-4 divide-y divide-line">
            {reviews.map((r) => (
              <li key={r.id} className="space-y-1 py-4 text-sm">
                <p className="font-bold text-ink">
                  <span aria-label={`Rated ${r.rating} out of 5`} className="text-cobalt">{"★".repeat(r.rating)}<span className="text-ink/20">{"★".repeat(5 - r.rating)}</span></span>
                  {r.title ? <span className="ml-2">{r.title}</span> : null}
                </p>
                <p className="text-ink/85">{r.body}</p>
                <p className="text-xs text-ink/60">{r.authorName}, verified purchase</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      {also.length > 0 ? (
        <section aria-labelledby="also-heading">
          <h2 id="also-heading" className="type-wide mb-5 text-[1.6rem]">You might also like</h2>
          <div className="grid grid-cols-2 gap-x-4 gap-y-8 md:grid-cols-4">
            {also.map((r) => <ProductCard key={r.card.id} p={r.card} />)}
          </div>
        </section>
      ) : null}

      <RecordProductView slug={product.slug} />
      {product.variants.length > 0 ? <StickyBuyBar title={product.title} variants={product.variants.map((v) => ({ id: v.id, priceCents: v.priceCents }))} /> : null}
    </article>
  );
}
