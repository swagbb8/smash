import { checkFulfillmentFunding } from "../automation/supplier-payments";
import type { PrismaClient } from "@prisma/client";
import type Stripe from "stripe";
import { brand } from "@/config/brand";
import { canAcceptCheckout, type ControlState } from "../commerce/controls";
import { stripeMode } from "./stripe";
import { sellableVariantWhere } from "../storefront/visibility";
import { getPricingPolicy } from "../commerce/policy";
import { CustomerFacingError } from "../errors";
import { getCheckoutSettings, type CheckoutSettingsValue, type TaxMode } from "../checkout/settings";
import { quoteShipping } from "../checkout/shipping";
import { computeTax, loadTaxRates, productTaxCode, STRIPE_SHIPPING_TAX_CODE, tableNeedsState, taxableBase, type TaxStatus } from "../checkout/tax";

export interface CheckoutLine { variantId: string; quantity: number }

export interface PreparedCheckout {
  subtotalCents: number;
  discountCents: number;
  couponCode?: string;
  shippingCents: number;
  /** How shipping was worked out (see ShippingSource), and the package weight when known. */
  shippingSource?: string;
  shippingWeightG?: number | null;
  /** Tax added to the total now (TABLE mode). STRIPE_TAX is computed by Stripe after the address is entered. */
  taxCents?: number;
  taxMode?: TaxMode;
  taxStatus?: TaxStatus;
  taxJurisdiction?: string | null;
  taxRateBps?: number | null;
  totalCents: number;
  lines: { variantId: string; productTitle: string; optionLabel: string; quantity: number; unitPriceCents: number; image?: string; taxCode?: string }[];
  /** Settings the quote was made under; used to build the Stripe session. */
  settings?: CheckoutSettingsValue;
}

/** Prices come from the database only. The browser never supplies a price. */
export async function prepareCheckout(db: PrismaClient, lines: CheckoutLine[], opts: { couponCode?: string; isFirstOrder?: boolean; isGuest?: boolean; state?: string | null; /** Cart preview: a missing state shows tax as not yet calculated instead of failing. */ estimate?: boolean } = {}): Promise<PreparedCheckout> {
  if (lines.length === 0) throw new CustomerFacingError("Your cart is empty");
  // With automatic supplier payment on, take no new orders the supplier wallet cannot pay for.
  // A prepaid supplier wallet must be able to fund this cart before the customer pays (a missing or stale balance never counts as enough).
  if (!opts.estimate) {
    const funding = await checkFulfillmentFunding(db, lines, { loadAdapters: async () => (await import("../runtime")).getActiveAdapters(db) });
    if (!funding.ok) throw new CustomerFacingError("Checkout is paused for a few minutes. Please try again shortly.");
  }
  const variants = await db.variant.findMany({
    where: { id: { in: lines.map((l) => l.variantId) }, ...sellableVariantWhere() },
    include: { product: true },
  });
  const out: PreparedCheckout["lines"] = [];
  let subtotal = 0;
  const settings = await getCheckoutSettings(db);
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
      taxCode: productTaxCode(v.product, settings),
    });
  }
  // Free-shipping threshold is an owner setting in the pricing policy; default $50.
  const { freeShippingThresholdCents } = await getPricingPolicy(db);
  const ship = await quoteShipping(db, lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })), { subtotalCents: subtotal, freeThresholdCents: freeShippingThresholdCents, settings });
  const shipping = ship.cents;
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
    if (q.profitGuard) {
      // Spin codes never push an item below the minimum profit: the discount is capped at the safe headroom.
      const { safeDiscountHeadroomCents } = await import("../promotions/profit-guard");
      const policy = await getPricingPolicy(db);
      const headroom = await safeDiscountHeadroomCents(db, out.map((l) => ({ variantId: l.variantId, quantity: l.quantity, unitPriceCents: l.unitPriceCents })), policy);
      discount = Math.min(discount, headroom);
      if (discount <= 0) throw new CustomerFacingError("This spin code can't be used on the items in your cart.");
    }
  }
  let tax = computeTax({ mode: "OFF", taxableCents: 0, rates: [] });
  if (settings.taxMode === "TABLE") {
    const rates = await loadTaxRates(db);
    // A buyer must pick a state once the owner has registered states, otherwise tax would silently be skipped.
    if (tableNeedsState(rates) && !opts.state && !opts.estimate) throw new CustomerFacingError("Choose your state so sales tax can be calculated.");
    tax = computeTax({ mode: "TABLE", taxableCents: taxableBase({ subtotalCents: subtotal, discountCents: discount, shippingCents: shipping, taxShipping: settings.taxShipping }), state: opts.state, rates });
  } else if (settings.taxMode === "STRIPE_TAX") {
    tax = computeTax({ mode: "STRIPE_TAX", taxableCents: 0, rates: [] });
  }
  return {
    subtotalCents: subtotal, discountCents: discount, couponCode,
    shippingCents: shipping, shippingSource: ship.source, shippingWeightG: ship.weightG,
    taxCents: tax.taxCents, taxMode: tax.mode, taxStatus: tax.status, taxJurisdiction: tax.jurisdiction, taxRateBps: tax.rateBps,
    totalCents: subtotal - discount + shipping + tax.taxCents, lines: out, settings,
  };
}

/** Builds Stripe Checkout line items for a prepared cart (test mode unless owner enabled live). */
export function toStripeLineItems(p: PreparedCheckout): Stripe.Checkout.SessionCreateParams.LineItem[] {
  const stripeTax = p.taxMode === "STRIPE_TAX";
  const items: Stripe.Checkout.SessionCreateParams.LineItem[] = p.lines.map((l) => ({
    quantity: l.quantity,
    price_data: {
      currency: brand.currency,
      unit_amount: l.unitPriceCents,
      ...(stripeTax ? { tax_behavior: "exclusive" as const } : {}),
      product_data: {
        name: `${l.productTitle} (${l.optionLabel})`,
        images: l.image ? [l.image] : undefined,
        ...(stripeTax && l.taxCode ? { tax_code: l.taxCode } : {}),
      },
    },
  }));
  if (p.shippingCents > 0) {
    items.push({
      quantity: 1,
      price_data: {
        currency: brand.currency,
        unit_amount: p.shippingCents,
        ...(stripeTax ? { tax_behavior: "exclusive" as const } : {}),
        product_data: { name: "Shipping", ...(stripeTax ? { tax_code: STRIPE_SHIPPING_TAX_CODE } : {}) },
      },
    });
  }
  if (p.taxMode === "TABLE" && (p.taxCents ?? 0) > 0) {
    const label = p.taxJurisdiction ? `Sales tax (${p.taxJurisdiction.replace("US-", "")}${p.taxRateBps ? ` ${(p.taxRateBps / 100).toFixed(2)}%` : ""})` : "Sales tax";
    items.push({ quantity: 1, price_data: { currency: brand.currency, unit_amount: p.taxCents ?? 0, product_data: { name: label } } });
  }
  return items;
}

/** Stripe Tax session options. Only set when the owner chose STRIPE_TAX; a Stripe account without Tax enabled will refuse the session. */
export function stripeTaxParams(p: Pick<PreparedCheckout, "taxMode">): Pick<Stripe.Checkout.SessionCreateParams, "automatic_tax"> {
  return p.taxMode === "STRIPE_TAX" ? { automatic_tax: { enabled: true } } : {};
}

export function assertCheckoutAllowed(controls: ControlState, key = process.env.STRIPE_SECRET_KEY) {
  const mode = stripeMode(key);
  if (mode === "none") throw new Error("Stripe is not configured");
  const d = canAcceptCheckout(controls, mode === "live" ? "live" : "test");
  if (!d.allowed) throw new Error(d.reason);
  return mode;
}
