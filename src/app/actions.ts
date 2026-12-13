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

export type AddState = { status: "added"; at: number } | { status: "error"; message: string; at: number } | null;

/** Product page version of add to cart: stays on the page and reports back so the page can confirm it. */
export async function addToCartWithStateAction(_prev: AddState, formData: FormData): Promise<AddState> {
  const variantId = String(formData.get("variantId") ?? "");
  const quantity = Number(formData.get("quantity") ?? 1);
  try {
    await addToCart(await visitorId(), variantId, Number.isFinite(quantity) ? quantity : 1);
  } catch {
    return { status: "error", message: "This option can't be added right now. Pick another or try again.", at: Date.now() };
  }
  revalidatePath("/cart");
  revalidatePath("/", "layout");
  return { status: "added", at: Date.now() };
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

/** Build Mode: adds every chosen item to the cart. An item that sold out since the page loaded is skipped. */
export async function addBuildToCartAction(formData: FormData) {
  const variants = formData.getAll("variant").map(String).filter((v) => /^[a-z0-9]{8,40}$/i.test(v)).slice(0, 20);
  const back = String(formData.get("back") ?? "/build");
  const id = await visitorId();
  let added = 0;
  for (const v of variants) {
    try { await addToCart(id, v, 1); added++; } catch { /* skipped */ }
  }
  revalidatePath("/cart");
  revalidatePath("/", "layout");
  redirect(`/cart?added=${added}&from=${encodeURIComponent(back.startsWith("/build/") ? back : "/build")}`);
}

/** Smart Cart: replace one cart item with a suggested look-alike, keeping the quantity. */
export async function smartCartSwapAction(formData: FormData) {
  const from = String(formData.get("from") ?? "");
  const to = String(formData.get("to") ?? "");
  const id = await visitorId();
  let ok = false;
  const line = await db.cartItem.findFirst({ where: { cartId: id, variantId: from } });
  if (line && from !== to) {
    try { await addToCart(id, to, line.quantity); await setCartQuantity(id, from, 0); ok = true; } catch { ok = false; }
  }
  revalidatePath("/cart");
  revalidatePath("/", "layout");
  redirect(`/cart?smart=${ok ? "swapped" : "unavailable"}`);
}

/** Smart Cart one-tap optimisation: re-checks the cart on the server and applies every swap of one kind. */
export async function smartCartApplyAction(formData: FormData) {
  const mode = String(formData.get("mode") ?? "") === "faster" ? "faster" : "cheaper";
  const id = await visitorId();
  const { analyzeCart, inBulk } = await import("@/lib/storefront/smart-cart");
  const report = await analyzeCart(db, id);
  let n = 0;
  for (const s of report.suggestions) {
    if (!inBulk(s) || s.kind !== mode) continue;
    try { await addToCart(id, s.alt.variantId, s.line.quantity); await setCartQuantity(id, s.line.variantId, 0); n++; } catch { /* sold out meanwhile: keep the original */ }
  }
  revalidatePath("/cart");
  revalidatePath("/", "layout");
  redirect(`/cart?smart=applied&n=${n}`);
}
