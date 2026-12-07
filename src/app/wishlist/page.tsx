import { sellableProductWhere } from "@/lib/storefront/visibility";
import { db } from "@/lib/db";
import { readVisitorId as visitorId } from "@/lib/visitor";
import { ProductCard } from "@/components/ProductCard";


export default async function WishlistPage() {
  const vid = await visitorId();
  const items = vid ? await db.wishlistItem.findMany({
    where: { visitorId: vid, product: sellableProductWhere() },
    include: { product: { include: { variants: { orderBy: { priceCents: "asc" }, take: 1 } } } },
    orderBy: { createdAt: "desc" },
  }) : [];
  if (items.length === 0) return (
    <div className="py-16 text-center">
      <h1 className="mb-2 text-2xl font-bold">Wishlist</h1>
      <p className="text-neutral-500">Your wishlist is empty.</p>
    </div>
  );
  return (
    <div>
      <h1 className="mb-4 text-2xl font-bold">Wishlist</h1>
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        {items.map((w) => (
          <ProductCard key={w.id} p={{
            slug: w.product.slug, title: w.product.title, brand: w.product.brand, image: w.product.imageUrls[0],
            priceCents: w.product.variants[0]?.priceCents ?? 0, compareAtCents: null, rating: null, reviewCount: 0,
          }} />
        ))}
      </div>
    </div>
  );
}
