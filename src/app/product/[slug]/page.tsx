import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { money } from "@/lib/format";
import { addToCartAction, toggleWishlistAction } from "../../actions";
import { readVisitorId as visitorId } from "@/lib/visitor";
import { sellableProductWhere } from "@/lib/storefront/visibility";


export default async function ProductPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const product = await db.product.findFirst({
    where: { slug, ...sellableProductWhere() },
    include: {
      variants: { where: { available: true }, orderBy: { priceCents: "asc" } },
      reviews: { where: { published: true }, orderBy: { createdAt: "desc" }, take: 20 },
    },
  });
  if (!product) notFound();
  const vid = await visitorId();
  const wished = vid ? !!(await db.wishlistItem.findUnique({ where: { visitorId_productId: { visitorId: vid, productId: product.id } } })) : false;
  const avg = product.reviews.length ? product.reviews.reduce((s, r) => s + r.rating, 0) / product.reviews.length : null;
  const first = product.variants[0];

  return (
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
        {avg !== null ? <p className="text-sm">★ {avg.toFixed(1)} · {product.reviews.length} verified reviews</p> : <p className="text-sm text-neutral-500">No reviews yet</p>}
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

        <div className="prose prose-sm max-w-none whitespace-pre-line text-neutral-700">{product.description}</div>

        <section className="border-t pt-6">
          <h2 className="mb-3 font-bold">Reviews</h2>
          <p className="mb-4 text-xs text-neutral-500">Only customers who bought and received this item can leave a review.</p>
          {product.reviews.length === 0 ? <p className="text-sm text-neutral-500">No reviews yet.</p> : null}
          <ul className="space-y-4">
            {product.reviews.map((r) => (
              <li key={r.id} className="text-sm">
                <p className="font-semibold">★ {r.rating} {r.title}</p>
                <p className="text-neutral-700">{r.body}</p>
                <p className="text-xs text-neutral-500">{r.authorName} · Verified purchase</p>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
