import { readVisitorId as visitorId } from "@/lib/visitor";
import { getCartLines } from "@/lib/storefront/cart";
import { money } from "@/lib/format";
import { db } from "@/lib/db";
import { getPricingPolicy } from "@/lib/commerce/policy";
import { updateCartAction } from "../actions";


export default async function CartPage() {
  const lines = await getCartLines(await visitorId());
  const subtotal = lines.reduce((s, l) => s + l.unitPriceCents * l.quantity, 0);
  const { freeShippingThresholdCents } = await getPricingPolicy(db);
  const shipping = subtotal >= freeShippingThresholdCents || subtotal === 0 ? 0 : 599;
  if (lines.length === 0) {
    return <div className="py-16 text-center"><p className="text-lg">Your cart is empty.</p><a href="/shop" className="mt-4 inline-block underline">Continue shopping</a></div>;
  }
  return (
    <div className="grid gap-8 md:grid-cols-[1fr_320px]">
      <ul className="divide-y">
        {lines.map((l) => (
          <li key={l.variantId} className="flex gap-4 py-4">
            {l.image ? <img src={l.image} alt="" className="h-20 w-20 rounded bg-neutral-100 object-cover" /> : null}
            <div className="flex-1">
              <a href={`/product/${l.slug}`} className="font-medium">{l.title}</a>
              <p className="text-sm text-neutral-500">{l.optionLabel} · {money(l.unitPriceCents)}</p>
              <form action={updateCartAction} className="mt-2 flex items-center gap-2 text-sm">
                <input type="hidden" name="variantId" value={l.variantId} />
                <input name="quantity" type="number" min={0} max={20} defaultValue={l.quantity} className="w-16 rounded border px-2 py-1" />
                <button className="underline">Update</button>
              </form>
            </div>
            <p className="font-semibold">{money(l.unitPriceCents * l.quantity)}</p>
          </li>
        ))}
      </ul>
      <aside className="h-fit space-y-3 rounded-xl border p-5">
        <div className="flex justify-between text-sm"><span>Subtotal</span><span>{money(subtotal)}</span></div>
        <div className="flex justify-between text-sm"><span>Shipping</span><span>{shipping === 0 ? "Free" : money(shipping)}</span></div>
        <div className="flex justify-between border-t pt-3 font-bold"><span>Total</span><span>{money(subtotal + shipping)}</span></div>
        <form action="/api/checkout" method="post" className="space-y-2">
          <label className="block text-sm">Coupon code
            <input name="coupon" maxLength={64} autoComplete="off" className="mt-1 w-full rounded border px-3 py-2 uppercase" />
          </label>
          <p className="text-xs text-neutral-500">Any discount is calculated from current prices and shown on the Stripe payment page.</p>
          <button className="btn-primary w-full">Checkout securely</button>
        </form>
        <p className="text-xs text-neutral-500">Payments are processed by Stripe.</p>
      </aside>
    </div>
  );
}
