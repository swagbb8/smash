"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { ensureVisitorId as visitorId } from "@/lib/visitor";
import { addToCart, setCartQuantity, toggleWishlist } from "@/lib/storefront/cart";
import { currentCustomer } from "@/lib/accounts/session";
import { sellableProductWhere } from "@/lib/storefront/visibility";
import { isProductSlug } from "@/lib/storefront/recent";
import { submitReview } from "@/lib/reviews/service";
import { chosenVariants, storefrontKits } from "@/lib/kits/queries";

export async function addToCartAction(formData: FormData) {
  const variantId = String(formData.get("variantId") ?? "");
  const quantity = Number(formData.get("quantity") ?? 1);
  const id = await visitorId();
  await addToCart(id, variantId, quantity);
  revalidatePath("/cart");
  revalidatePath("/", "layout");
}

export async function updateCartAction(formData: FormData) {
  const id = await visitorId();
  await setCartQuantity(id, String(formData.get("variantId")), Number(formData.get("quantity")));
  revalidatePath("/cart");
  revalidatePath("/", "layout");
}

export async function toggleWishlistAction(formData: FormData) {
  const id = await visitorId();
  await toggleWishlist(id, String(formData.get("productId")));
  revalidatePath("/wishlist");
}

/**
 * Reviews come from a signed-in customer with a paid order line for the product. The purchaser is
 * identified from the session, never from a typed email. Failures return to the product page with a message.
 */
export async function submitReviewAction(formData: FormData) {
  const slug = String(formData.get("slug") ?? "");
  if (!isProductSlug(slug)) redirect("/shop");
  const productPath = `/product/${slug}`;
  const customer = await currentCustomer(db);
  if (!customer) redirect(`/account?error=${encodeURIComponent("Sign in to review a product you bought")}`);
  const product = await db.product.findFirst({ where: { slug, ...sellableProductWhere() }, select: { id: true } });
  if (!product) redirect("/shop");
  const r = await submitReview(db, {
    customerId: customer.id,
    productId: product.id,
    rating: formData.get("rating"),
    title: formData.get("title"),
    body: formData.get("body"),
  });
  revalidatePath(productPath);
  if (!r.ok) redirect(`${productPath}?reviewError=${encodeURIComponent(r.error)}`);
  redirect(`${productPath}?reviewed=1`);
}

/** Adds one cart line per kit item: the variant the shopper picked, or the cheapest available one. */
export async function addKitToCartAction(formData: FormData) {
  const slug = String(formData.get("kit") ?? "");
  if (!/^[a-z0-9-]{1,80}$/.test(slug)) redirect("/kits");
  const [kit] = await storefrontKits(db, { slug });
  if (!kit) redirect("/kits");
  const id = await visitorId();
  let added = 0;
  for (const variantId of chosenVariants(kit, (productId) => {
    const v = formData.get(`variant_${productId}`);
    return typeof v === "string" ? v : null;
  })) {
    try {
      await addToCart(id, variantId, 1);
      added++;
    } catch {
      // An item that sold out since the page loaded is skipped; the rest still go in.
    }
  }
  revalidatePath("/cart");
  revalidatePath("/", "layout");
  redirect(`/cart?kit=${encodeURIComponent(kit.slug)}&added=${added}`);
}
