import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { money } from "@/lib/format";
import { addToCartAction, toggleWishlistAction } from "../../actions";
import { readVisitorId as visitorId } from "@/lib/visitor";
import { currentCustomer } from "@/lib/accounts/session";
import { sellableProductWhere } from "@/lib/storefront/visibility";
import { readRecentSlugs } from "@/lib/storefront/recent-server";
import { customersAlsoViewed } from "@/lib/storefront/recommendations";
import { productRating } from "@/lib/reviews/service";
import { PAID_ORDER_STATUSES } from "@/lib/orders/statuses";
import { ProductCard } from "@/components/ProductCard";
import { RecordProductView } from "@/components/RecordProductView";
import { SubscribeForm } from "@/components/SubscribeForm";
import { ReviewForm } from "@/components/ReviewForm";
import { ProductGallery } from "@/components/ProductGallery";
import { ProductSafetyPanel } from "@/components/ProductSafetyPanel";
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

  const [vid, customer, rating, reviews, recentSlugs] = await Promise.all([
    visitorId(),
    currentCustomer(db),
    productRating(db, product.id),
    db.review.findMany({ where: { productId: product.id, published: true }, orderBy: { createdAt: "desc" }, take: 20 }),
    readRecentSlugs(),
  ]);
  const wished = vid ? !!(await db.wishlistItem.findUnique({ where: { visitorId_productId: { visitorId: vid, productId: product.id } } })) : false;

  // A review needs a paid order line for this product that has no review yet.
  const lines = customer
    ? await db.orderItem.findMany({
        where: { productId: product.id, order: { customerId: customer.id, status: { in: [...PAID_ORDER_STATUSES] } } },
        select: { id: true },
      })
    : [];
  const reviewedLines = lines.length ? await db.review.count({ where: { orderItemId: { in: lines.map((l) => l.id) } } }) : 0;
  const canReview = lines.length > reviewedLines;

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
  const images = product.imageUrls.slice(0, 4);
  // Descriptions are shown through the claims filter; disease-claim sentences never reach the page.
  const safeDescription = buildSafetyView(product).description;

  return (
    <article className="space-y-10">
      <nav aria-label="Breadcrumb">
        <ol className="flex flex-wrap items-center text-sm text-neutral-700">
          <li className="flex items-center"><Link href="/" className="inline-flex min-h-11 min-w-11 items-center justify-center hover:text-neutral-900 hover:underline">Home</Link></li>
          {product.category ? (
            <li className="flex items-center">
              <span aria-hidden="true" className="px-1">/</span>
              <Link href={`/shop?category=${product.category.slug}`} className="inline-flex min-h-11 min-w-11 items-center hover:text-neutral-900 hover:underline">{product.category.name}</Link>
            </li>
          ) : null}
          <li className="flex min-w-0 items-center">
            <span aria-hidden="true" className="px-1">/</span>
            <span aria-current="page" className="min-w-0 truncate py-2 text-neutral-900">{product.title}</span>
          </li>
        </ol>
      </nav>

      <div className="grid gap-8 md:grid-cols-2 md:gap-12">
        <ProductGallery images={images} title={product.title} />

        <div className="space-y-6">
          <header className="space-y-2">
            {product.brand ? <p className="text-sm font-medium uppercase tracking-wide text-neutral-700">{product.brand}</p> : null}
            <h1 className="text-2xl font-bold leading-tight md:text-3xl">{product.title}</h1>
            {rating.average !== null ? (
              <p className="text-sm text-neutral-800">
                <span aria-label={`Rated ${rating.average.toFixed(1)} out of 5`}>★ {rating.average.toFixed(1)}</span> · {rating.count} verified {rating.count === 1 ? "review" : "reviews"}
              </p>
            ) : (
              <p className="text-sm text-neutral-700">No reviews yet</p>
            )}
          </header>

          {first ? (
            <div className="flex flex-wrap items-baseline gap-x-3">
              <p className="text-3xl font-extrabold text-neutral-900">{pricesDiffer ? "From " : ""}{money(first.priceCents)}</p>
              {first.compareAtCents !== null && first.compareAtCents > first.priceCents ? (
                <p className="text-base text-neutral-600 line-through"><span className="sr-only">Was </span>{money(first.compareAtCents)}</p>
              ) : null}
            </div>
          ) : (
            <p className="text-lg font-semibold text-neutral-800">Currently unavailable</p>
          )}

          {product.variants.length > 0 ? (
            <form action={addToCartAction} className="space-y-4">
              <label className="block text-sm font-medium">
                Option
                <select name="variantId" className="mt-1 h-12 w-full rounded-lg border border-neutral-300 bg-white px-3 text-base">
                  {product.variants.map((v) => (
                    <option key={v.id} value={v.id}>{v.optionLabel} — {money(v.priceCents)}</option>
                  ))}
                </select>
              </label>
              <div className="flex items-end gap-3">
                <label className="block text-sm font-medium">
                  Quantity
                  <input name="quantity" type="number" inputMode="numeric" min={1} max={20} defaultValue={1} className="mt-1 h-12 w-24 rounded-lg border border-neutral-300 bg-white px-3 text-base" />
                </label>
                <button type="submit" className="btn-primary h-12 flex-1 text-base">Add to cart</button>
              </div>
            </form>
          ) : (
            <p className="rounded-lg bg-neutral-100 p-4 text-sm text-neutral-800">This item cannot be ordered right now.</p>
          )}

          <form action={toggleWishlistAction}>
            <input type="hidden" name="productId" value={product.id} />
            <button type="submit" className="inline-flex min-h-11 w-full items-center justify-center rounded-full border border-neutral-400 px-5 text-sm font-semibold hover:border-neutral-900">
              {wished ? "Remove from wishlist" : "Save to wishlist"}
            </button>
          </form>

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

      {safeDescription ? (
        <section aria-labelledby="description-heading" className="max-w-3xl">
          <h2 id="description-heading" className="text-lg font-bold">Description</h2>
          <p className="mt-2 whitespace-pre-line leading-relaxed text-neutral-800">{safeDescription}</p>
        </section>
      ) : null}

      <ProductSafetyPanel product={product} />

      <section aria-labelledby="reviews-heading" className="border-t border-neutral-200 pt-8">
        <h2 id="reviews-heading" className="text-lg font-bold">Reviews</h2>
        <p className="mt-1 text-sm text-neutral-700">Only signed-in customers with a paid order for this item can leave a review.</p>
        {sp.reviewed ? <p className="mt-4 rounded-lg bg-green-50 p-3 text-sm text-green-900">Thank you. Your review is published.</p> : null}
        {sp.reviewError ? <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">{sp.reviewError}</p> : null}
        {canReview ? <div className="mt-4 max-w-xl"><ReviewForm slug={product.slug} /></div> : null}
        {reviews.length === 0 ? (
          <p className="mt-4 text-sm text-neutral-700">No reviews yet.</p>
        ) : (
          <ul className="mt-4 divide-y divide-neutral-200">
            {reviews.map((r) => (
              <li key={r.id} className="space-y-1 py-4 text-sm">
                <p className="font-semibold">
                  <span aria-label={`Rated ${r.rating} out of 5`}>★ {r.rating}</span>{r.title ? ` · ${r.title}` : ""}
                </p>
                <p className="text-neutral-800">{r.body}</p>
                <p className="text-xs text-neutral-700">{r.authorName} · Verified purchase</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      {also.length > 0 ? (
        <section aria-labelledby="also-heading">
          <h2 id="also-heading" className="mb-4 text-xl font-bold">Customers also viewed</h2>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            {also.map((r) => <ProductCard key={r.card.id} p={r.card} />)}
          </div>
        </section>
      ) : null}

      <RecordProductView slug={product.slug} />
    </article>
  );
}
