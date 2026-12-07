import { db } from "../db";
import { sellableVariantWhere } from "./visibility";

export async function getCartLines(cartId: string | null) {
  if (!cartId) return [];
  const items = await db.cartItem.findMany({
    where: { cartId, variant: sellableVariantWhere() },
    include: { variant: { include: { product: true } } },
    orderBy: { id: "asc" },
  });
  return items
    .map((i) => ({
      variantId: i.variantId,
      quantity: i.quantity,
      title: i.variant.product.title,
      slug: i.variant.product.slug,
      optionLabel: i.variant.optionLabel,
      unitPriceCents: i.variant.priceCents,
      image: i.variant.product.imageUrls[0],
    }));
}

export async function addToCart(cartId: string, variantId: string, quantity = 1) {
  const v = await db.variant.findFirst({ where: { id: variantId, ...sellableVariantWhere() }, include: { product: true } });
  if (!v) throw new Error("This item is unavailable");
  const q = Math.min(20, Math.max(1, Math.floor(quantity)));
  await db.cart.upsert({ where: { id: cartId }, update: {}, create: { id: cartId } });
  await db.cartItem.upsert({
    where: { cartId_variantId: { cartId, variantId } },
    update: { quantity: { increment: q } },
    create: { cartId, variantId, quantity: q },
  });
  // Repeated adds must not push a line past the checkout limit of 20.
  await db.cartItem.updateMany({ where: { cartId, variantId, quantity: { gt: 20 } }, data: { quantity: 20 } });
}

export async function setCartQuantity(cartId: string, variantId: string, quantity: number) {
  if (!Number.isFinite(quantity)) return; // NaN or Infinity from a tampered form: leave the cart unchanged
  if (quantity <= 0) {
    await db.cartItem.deleteMany({ where: { cartId, variantId } });
    return;
  }
  await db.cartItem.updateMany({ where: { cartId, variantId }, data: { quantity: Math.min(20, Math.floor(quantity)) } });
}

export async function toggleWishlist(visitorId: string, productId: string) {
  const existing = await db.wishlistItem.findUnique({ where: { visitorId_productId: { visitorId, productId } } });
  if (existing) {
    await db.wishlistItem.delete({ where: { id: existing.id } });
    return false;
  }
  await db.wishlistItem.create({ data: { visitorId, productId } });
  return true;
}
