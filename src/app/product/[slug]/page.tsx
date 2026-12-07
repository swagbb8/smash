import { notFound } from "next/navigation";
import Link from "next/link";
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

interface Flash { subError?: string; subscribed?: string; reviewError?: string; reviewed?: string }

export default async function ProductPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Flash> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const product = await db.product.findFirst({
    where: { slug, ...sellableProductWhere() },
    include: { variants: { where: { available: true }, orderBy: { priceCents: "asc" } } },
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
  const first = product.variants[0];

  return (
    <div className="space-y-12">
      <div className="grid gap-8 md:grid-cols-2">
        <div className="space-y-3">
          {product.imageUrls.slice(0, 4).map((src) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={src} src={src} alt={product.title} className="w-full rounded-xl bg-neutral-100" />
          ))}
        </div>
        <div className="space-y-5">
          {product.brand ? <p className="text-sm uppercase tracking-wide text-neutral-500">{product.brand}</p> : null}
          <h1 className="text-2xl font-bold">{product.title}</h1>
          {rating.average !== null ? (
            <p className="text-sm">★ {rating.average.toFixed(1)} · {rating.count} verified {rating.count === 1 ? "review" : "reviews"}</p>
          ) : (
            <p className="text-sm text-neutral-500">No reviews yet</p>
          )}
          {first ? <p className="text-3xl font-extrabold" style={{ color: "var(--brand-primary)" }}>{money(first.priceCents)}</p> : <p className="text-neutral-500">Currently unavailable</p>}

          {product.variants.length > 0 ? (
            <form action={addToCartAction} className="space-y-3">
              <label className="block text-sm font-medium">Option
                <select name="variantId" className="mt-1 w-full rounded border px-3 py-2">
                  {product.variants.map((v) => (
                    <option key={v.id} value={v.id}>{v.optionLabel} — {money(v.priceCents)}</option>
                  ))}
                </select>
              </label>
              <div className="flex items-center gap-3">
                <input name="quantity" type="number" min={1} max={20} defaultValue={1} className="w-20 rounded border px-2 py-2" />
                <button className="btn-primary flex-1">Add to cart</button>
              </div>
            </form>
          ) : null}

          <form action={toggleWishlistAction}>
            <input type="hidden" name="productId" value={product.id} />
            <button className="text-sm underline">{wished ? "Remove from wishlist" : "Save to wishlist"}</button>
          </form>

          {product.variants.length > 0 ? (
            <div className="space-y-2">
              {sp.subError ? <p className="rounded bg-red-50 p-3 text-sm text-red-700">{sp.subError}</p> : null}
              {sp.subscribed ? <p className="rounded bg-green-50 p-3 text-sm text-green-800">Subscription saved. Manage it in your account.</p> : null}
              {customer ? (
                <>
                  <SubscribeForm slug={product.slug} variants={product.variants.map((v) => ({ id: v.id, optionLabel: v.optionLabel, priceCents: v.priceCents }))} />
                  <p className="text-xs text-neutral-500">
                    Renewals are not charged yet: live subscription billing needs the store owner&apos;s approval.
                  </p>
                </>
              ) : (
                <p className="text-sm"><Link className="underline" href="/account">Sign in</Link> to subscribe and save on this product.</p>
              )}
            </div>
          ) : null}

          <div className="prose prose-sm max-w-none whitespace-pre-line text-neutral-700">{product.description}</div>
        </div>
      </div>

      <section className="border-t pt-6">
        <h2 className="mb-3 font-bold">Reviews</h2>
        <p className="mb-4 text-xs text-neutral-500">Only signed-in customers with a paid order for this item can leave a review.</p>
        {sp.reviewed ? <p className="mb-4 rounded bg-green-50 p-3 text-sm text-green-800">Thank you. Your review is published.</p> : null}
        {sp.reviewError ? <p className="mb-4 rounded bg-red-50 p-3 text-sm text-red-700">{sp.reviewError}</p> : null}
        {canReview ? <div className="mb-6 max-w-xl"><ReviewForm slug={product.slug} /></div> : null}
        {reviews.length === 0 ? <p className="text-sm text-neutral-500">No reviews yet.</p> : null}
        <ul className="space-y-4">
          {reviews.map((r) => (
            <li key={r.id} className="text-sm">
              <p className="font-semibold">★ {r.rating} {r.title}</p>
              <p className="text-neutral-700">{r.body}</p>
              <p className="text-xs text-neutral-500">{r.authorName} · Verified purchase</p>
            </li>
          ))}
        </ul>
      </section>

      {also.length > 0 ? (
        <section>
          <h2 className="mb-4 text-xl font-bold">Customers also viewed</h2>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            {also.map((r) => <ProductCard key={r.card.id} p={r.card} />)}
          </div>
        </section>
      ) : null}

      <RecordProductView slug={product.slug} />
    </div>
  );
}
