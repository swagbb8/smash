import { fulfillmentDelayNotice } from "@/lib/finance/business-funds";
import Link from "next/link";
import { readVisitorId as visitorId } from "@/lib/visitor";
import { getCartLines } from "@/lib/storefront/cart";
import { money, shortOptionLabel } from "@/lib/format";
import { db } from "@/lib/db";
import { getPricingPolicy } from "@/lib/commerce/policy";
import { prepareCheckout, type PreparedCheckout } from "@/lib/payments/checkout";
import { SHIPPING_SOURCE_TEXT } from "@/lib/checkout/shipping";
import { US_STATES, isUsState } from "@/lib/checkout/states";
import { updateCartAction } from "../actions";
import { ProductImage } from "@/components/ProductImage";
import { SmartCart } from "@/components/SmartCart";
import { analyzeCart, type SmartCartReport } from "@/lib/storefront/smart-cart";

// Standard shipping used only if the quote itself cannot be built (for example an item just went out of stock).
const STANDARD_SHIPPING_CENTS = 599;

export default async function CartPage({ searchParams }: { searchParams: Promise<{ state?: string; kit?: string; added?: string; coupon?: string; smart?: string; n?: string }> }) {
  const sp = await searchParams;
  const state = sp.state && isUsState(sp.state) ? sp.state.toUpperCase() : "";
  const cartId = await visitorId();
  const lines = await getCartLines(cartId);
  if (lines.length === 0) {
    return (
      <section className="mx-auto max-w-md space-y-4 py-16 text-center">
        <h1 className="text-2xl font-bold">Your cart is empty</h1>
        <p className="text-neutral-700">Items you add will appear here with their prices and totals.</p>
        <Link href="/shop" className="btn-primary">Continue shopping</Link>
      </section>
    );
  }

  const units = lines.reduce((n, l) => n + l.quantity, 0);
  const subtotal = lines.reduce((s, l) => s + l.unitPriceCents * l.quantity, 0);
  const { freeShippingThresholdCents } = await getPricingPolicy(db);
  // The same calculation checkout uses, so the cart total matches what is charged (before any coupon).
  let delayNotice: string | null = null;
  let quote: PreparedCheckout | null = null;
  try {
    delayNotice = await fulfillmentDelayNotice(db).catch(() => null);
    quote = await prepareCheckout(db, lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })), { state: state || null, estimate: true });
  } catch {
    quote = null;
  }
  const shipping = quote ? quote.shippingCents : subtotal === 0 || subtotal >= freeShippingThresholdCents ? 0 : STANDARD_SHIPPING_CENTS;
  const taxCents = quote?.taxCents ?? 0;
  const taxMode = quote?.taxMode ?? "OFF";

  // Smart Cart never blocks the cart: if the check fails, the cart shows without it.
  const smart: SmartCartReport | null = await analyzeCart(db, cartId).catch(() => null);
  const smartStatus = sp.smart === "swapped" ? "Swapped. Your cart is updated."
    : sp.smart === "unavailable" ? "That item just became unavailable, so nothing changed."
    : sp.smart === "applied" ? `Done: ${Math.max(0, Number(sp.n) || 0)} items swapped.` : null;

  const kitAdded = typeof sp.kit === "string" && /^[a-z0-9-]{1,80}$/.test(sp.kit) ? Math.max(0, Number(sp.added) || 0) : null;

  return (
    <div className="space-y-6">
      {kitAdded !== null ? (
        <p role="status" className="rounded-2xl bg-paper px-4 py-3 text-sm font-semibold text-ink">
          {kitAdded > 0 ? `Added ${kitAdded} kit item${kitAdded === 1 ? "" : "s"} to your cart. Change sizes or quantities below.` : "Those kit items just sold out, so nothing was added."}
        </p>
      ) : null}
      <h1 className="type-wide text-[2rem] md:text-[2.6rem]">Your cart</h1>
      {freeShippingThresholdCents > 0 ? (
        <div className="rounded-2xl bg-paper p-4">
          <p className="text-sm font-bold text-ink">
            {subtotal >= freeShippingThresholdCents
              ? "Nice, you unlocked free shipping."
              : `Add ${money(freeShippingThresholdCents - subtotal)} more to get free shipping.`}
          </p>
          <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-white" role="progressbar" aria-label="Progress to free shipping"
            aria-valuemin={0} aria-valuemax={freeShippingThresholdCents} aria-valuenow={Math.min(subtotal, freeShippingThresholdCents)}>
            <div className="h-full rounded-full bg-cobalt transition-[width] duration-500" style={{ width: `${Math.min(100, Math.round((subtotal / freeShippingThresholdCents) * 100))}%` }} />
          </div>
        </div>
      ) : null}

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_360px]">
        <section aria-labelledby="cart-items-heading" className="min-w-0">
          {smart ? <div className="mb-5"><SmartCart report={smart} status={smartStatus} /></div> : null}
          <h2 id="cart-items-heading" className="sr-only">Items in your cart</h2>
          <ul className="divide-y divide-neutral-200 border-y border-neutral-200">
            {lines.map((l) => (
              <li key={l.variantId} className="flex gap-4 py-5">
                <div className="h-24 w-24 shrink-0 overflow-hidden rounded-lg bg-neutral-100 sm:h-28 sm:w-28">
                  <ProductImage src={l.image} alt={l.title} />
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <Link href={`/product/${l.slug}`} className="font-semibold leading-snug hover:underline">{l.title}</Link>
                      <p className="text-sm text-neutral-700">{shortOptionLabel(l.title, l.optionLabel)}</p>
                      <p className="text-sm text-neutral-700">{money(l.unitPriceCents)} each</p>
                    </div>
                    <p className="shrink-0 font-bold text-neutral-900">{money(l.unitPriceCents * l.quantity)}</p>
                  </div>
                  <div className="mt-auto flex flex-wrap items-center gap-2">
                    <form action={updateCartAction} className="flex items-end gap-2">
                      <input type="hidden" name="variantId" value={l.variantId} />
                      <label className="block text-sm font-medium">
                        Quantity
                        <input name="quantity" type="number" inputMode="numeric" min={0} max={20} defaultValue={l.quantity} className="mt-1 block h-11 w-20 rounded-lg border border-neutral-300 bg-white px-3 text-base" />
                      </label>
                      <button type="submit" className="inline-flex min-h-11 items-center rounded-full border border-neutral-400 px-4 text-sm font-semibold hover:border-neutral-900">Update</button>
                    </form>
                    <form action={updateCartAction}>
                      <input type="hidden" name="variantId" value={l.variantId} />
                      <input type="hidden" name="quantity" value="0" />
                      <button type="submit" className="inline-flex min-h-11 items-center px-3 text-sm font-semibold underline">Remove</button>
                    </form>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <aside aria-labelledby="summary-heading" className="h-fit space-y-4 rounded-2xl border border-neutral-200 bg-neutral-50 p-5 lg:sticky lg:top-40">
          <h2 id="summary-heading" className="text-lg font-bold">Order summary</h2>
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between gap-4"><dt>Subtotal ({units} {units === 1 ? "item" : "items"})</dt><dd className="font-medium">{money(subtotal)}</dd></div>
            <div className="flex justify-between gap-4"><dt>Shipping</dt><dd className="font-medium" data-testid="cart-shipping">{shipping === 0 ? "Free" : money(shipping)}</dd></div>
            {quote?.shippingSource && shipping > 0 ? <p className="-mt-1 text-xs text-neutral-600">{SHIPPING_SOURCE_TEXT[quote.shippingSource] ?? ""}</p> : null}
            {taxMode === "TABLE" ? (
              <div className="flex justify-between gap-4"><dt>Sales tax{quote?.taxJurisdiction ? ` (${quote.taxJurisdiction.replace("US-", "")})` : ""}</dt><dd className="font-medium" data-testid="cart-tax">{quote?.taxStatus === "UNCONFIGURED" ? "Choose state" : money(taxCents)}</dd></div>
            ) : null}
            {taxMode === "STRIPE_TAX" ? (
              <div className="flex justify-between gap-4"><dt>Sales tax</dt><dd className="font-medium" data-testid="cart-tax">Calculated at checkout</dd></div>
            ) : null}
            <div className="flex justify-between gap-4 border-t border-neutral-300 pt-3 text-base font-bold"><dt>Total before discounts</dt><dd>{money(subtotal + shipping + taxCents)}</dd></div>
          </dl>
          {taxMode === "TABLE" ? (
            <form method="get" className="flex items-end gap-2 text-sm">
              <label className="block font-medium">Ship to state
                <select name="state" defaultValue={state} className="mt-1 block h-11 rounded-lg border border-neutral-300 bg-white px-3 text-base">
                  <option value="">Choose…</option>
                  {US_STATES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
                </select>
              </label>
              <button type="submit" className="inline-flex min-h-11 items-center rounded-full border border-neutral-400 px-4 text-sm font-semibold hover:border-neutral-900">Update tax</button>
            </form>
          ) : null}
          <p className="text-xs text-neutral-700">Free shipping applies to orders of {money(freeShippingThresholdCents)} or more.</p>

          <form action="/api/checkout" method="post" className="space-y-3 border-t border-neutral-300 pt-4">
            {delayNotice ? <p role="status" className="rounded-xl bg-amber-50 p-3 text-sm font-semibold text-amber-900">{delayNotice}</p> : null}
            <label className="block text-sm font-medium">
              Coupon code (optional)
              <input name="coupon" maxLength={64} autoComplete="off" defaultValue={typeof sp.coupon === "string" && /^[A-Za-z0-9_-]{3,32}$/.test(sp.coupon) ? sp.coupon : undefined} className="mt-1 h-11 w-full rounded-lg border border-neutral-300 bg-white px-3 text-base uppercase" />
            </label>
            <p className="text-xs text-neutral-700">Any discount is applied at payment. The final amount is shown on the Stripe payment page.</p>
            {state ? <input type="hidden" name="state" value={state} /> : null}
            <button type="submit" className="btn-primary w-full">Checkout securely</button>
          </form>
          <p className="text-xs text-neutral-700">Payments are processed by Stripe.</p>
        </aside>
      </div>
    </div>
  );
}
