import type { PrismaClient } from "@prisma/client";
import type Stripe from "stripe";
import { brand } from "@/config/brand";
import { canAcceptCheckout, type ControlState } from "../commerce/controls";
import { stripeMode } from "./stripe";
import { sellableVariantWhere } from "../storefront/visibility";
import { getPricingPolicy } from "../commerce/policy";
import { CustomerFacingError } from "../errors";

export interface CheckoutLine { variantId: string; quantity: number }

export interface PreparedCheckout {
  subtotalCents: number;
  discountCents: number;
  couponCode?: string;
  shippingCents: number;
  totalCents: number;
  lines: { variantId: string; productTitle: string; optionLabel: string; quantity: number; unitPriceCents: number; image?: string }[];
}

/** Prices come from the database only. The browser never supplies a price. */
export async function prepareCheckout(db: PrismaClient, lines: CheckoutLine[], opts: { couponCode?: string; isFirstOrder?: boolean; isGuest?: boolean } = {}): Promise<PreparedCheckout> {
  if (lines.length === 0) throw new CustomerFacingError("Your cart is empty");
  const variants = await db.variant.findMany({
    where: { id: { in: lines.map((l) => l.variantId) }, ...sellableVariantWhere() },
    include: { product: true },
  });
  const out: PreparedCheckout["lines"] = [];
  let subtotal = 0;
  const categoryOf = new Map<string, string>();
  for (const l of lines) {
    // Customer messages name no ids; the variant id is not needed to fix the cart.
    const v = variants.find((x) => x.id === l.variantId);
    if (!v) throw new CustomerFacingError("Item unavailable. Refresh your cart and try again.");
    if (!Number.isInteger(l.quantity) || l.quantity < 1 || l.quantity > 20) throw new CustomerFacingError("Choose a quantity from 1 to 20 (invalid quantity).");
    subtotal += v.priceCents * l.quantity;
    if (v.product.categoryId) categoryOf.set(v.id, v.product.categoryId);
    out.push({
      variantId: v.id,
      productTitle: v.product.title,
      optionLabel: v.optionLabel,
      quantity: l.quantity,
      unitPriceCents: v.priceCents,
      image: v.product.imageUrls[0],
    });
  }
  // Free-shipping threshold is an owner setting in the pricing policy; default $50.
  const { freeShippingThresholdCents } = await getPricingPolicy(db);
  const shipping = subtotal >= freeShippingThresholdCents ? 0 : 599;
  let discount = 0;
  let couponCode: string | undefined;
  if (opts.couponCode) {
    const { quoteCoupon } = await import("../promotions/service");
    const q = await quoteCoupon(db, opts.couponCode, {
      subtotalCents: subtotal,
      isFirstOrder: opts.isFirstOrder ?? false,
      isGuest: opts.isGuest ?? false,
      lines: out.map((l) => ({ categoryId: categoryOf.get(l.variantId), lineCents: l.unitPriceCents * l.quantity })),
    });
    discount = q.discountCents;
    couponCode = q.code;
  }
  return { subtotalCents: subtotal, discountCents: discount, couponCode, shippingCents: shipping, totalCents: subtotal - discount + shipping, lines: out };
}

/** Builds Stripe Checkout line items for a prepared cart (test mode unless owner enabled live). */
export function toStripeLineItems(p: PreparedCheckout): Stripe.Checkout.SessionCreateParams.LineItem[] {
  const items: Stripe.Checkout.SessionCreateParams.LineItem[] = p.lines.map((l) => ({
    quantity: l.quantity,
    price_data: {
      currency: brand.currency,
      unit_amount: l.unitPriceCents,
      product_data: {
        name: `${l.productTitle} (${l.optionLabel})`,
        images: l.image ? [l.image] : undefined,
      },
    },
  }));
  if (p.shippingCents > 0) {
    items.push({
      quantity: 1,
      price_data: { currency: brand.currency, unit_amount: p.shippingCents, product_data: { name: "Shipping" } },
    });
  }
  return items;
}

export function assertCheckoutAllowed(controls: ControlState, key = process.env.STRIPE_SECRET_KEY) {
  const mode = stripeMode(key);
  if (mode === "none") throw new Error("Stripe is not configured");
  const d = canAcceptCheckout(controls, mode === "live" ? "live" : "test");
  if (!d.allowed) throw new Error(d.reason);
  return mode;
}
