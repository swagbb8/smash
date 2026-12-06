"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { ensureVisitorId as visitorId } from "@/lib/visitor";
import { addToCart, setCartQuantity, toggleWishlist } from "@/lib/storefront/cart";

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

/** Reviews are accepted only from a verified purchaser: a shipped or delivered order line for this product. */
export async function submitReviewAction(formData: FormData) {
  const productId = String(formData.get("productId"));
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const rating = Math.round(Number(formData.get("rating")));
  const body = String(formData.get("body") ?? "").slice(0, 2000);
  const title = String(formData.get("title") ?? "").slice(0, 120);
  if (rating < 1 || rating > 5) throw new Error("Rating must be 1 to 5");
  const candidates = await db.orderItem.findMany({
    where: { productId, order: { email, status: { in: ["SHIPPED", "DELIVERED", "PARTIALLY_SHIPPED"] } } },
    select: { id: true },
  });
  const reviewed = await db.review.findMany({ where: { orderItemId: { in: candidates.map((c) => c.id) } }, select: { orderItemId: true } });
  const line = candidates.find((c) => !reviewed.some((r) => r.orderItemId === c.id));
  if (!line) throw new Error("Only verified purchasers can review this product");
  // The public byline never shows any part of the buyer's email address.
  await db.review.create({
    data: { productId, orderItemId: line.id, rating, title, body, authorName: "Verified buyer", verified: true },
  });
  const slug = String(formData.get("slug") ?? "");
  revalidatePath(`/product/${slug}`);
  redirect(`/product/${slug}`);
}
