import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { readVisitorId as visitorId } from "@/lib/visitor";
import { getCartLines } from "@/lib/storefront/cart";
import { assertCheckoutAllowed, prepareCheckout, stripeTaxParams, toStripeLineItems } from "@/lib/payments/checkout";
import { createPendingOrder } from "@/lib/payments/orders";
import { getStripe } from "@/lib/payments/stripe";
import { getControls } from "@/lib/runtime";
import { brand } from "@/config/brand";
import { currentCustomer } from "@/lib/accounts/session";
import { CustomerFacingError } from "@/lib/errors";
import { isSameOrigin } from "@/lib/security/request";


/** Creates a Stripe Checkout Session. Test mode unless the owner has explicitly enabled live checkout. */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return NextResponse.json({ error: "Request refused." }, { status: 403 });
  try {
    const controls = await getControls();
    assertCheckoutAllowed(controls);
    const cart = await getCartLines(await visitorId());
    if (cart.length === 0) throw new CustomerFacingError("Your cart is empty");
    const form = await req.formData().catch(() => null);
    const couponCode = typeof form?.get("coupon") === "string" ? String(form.get("coupon")).slice(0, 64) : undefined;
    const state = typeof form?.get("state") === "string" ? String(form.get("state")).trim().slice(0, 2).toUpperCase() : undefined;
    const customer = await currentCustomer(db);
    const prior = customer ? await db.order.count({ where: { customerId: customer.id, status: { not: "PENDING_PAYMENT" } } }) : 0;
    const prepared = await prepareCheckout(db, cart.map((c) => ({ variantId: c.variantId, quantity: c.quantity })), {
      couponCode: couponCode || undefined,
      isFirstOrder: prior === 0,
      isGuest: !customer,
      state,
    });
    const stripe = getStripe({ allowLive: controls.liveCheckoutEnabled });
    const discounts = prepared.discountCents > 0
      ? [{ coupon: (await stripe.coupons.create({ amount_off: prepared.discountCents, currency: brand.currency, duration: "once", name: prepared.couponCode ?? "Discount" })).id }]
      : undefined;
    const site = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: toStripeLineItems(prepared),
      success_url: `${site}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${site}/checkout/cancel`,
      shipping_address_collection: { allowed_countries: ["US"] },
      customer_creation: "if_required",
      discounts,
      ...stripeTaxParams(prepared),
      metadata: { brand: brand.name },
    });
    await createPendingOrder(db, prepared, "pending@checkout", session.id, customer?.id ?? null);
    return NextResponse.redirect(session.url!, 303);
  } catch (e) {
    if (e instanceof CustomerFacingError) return NextResponse.json({ error: e.message }, { status: 400 });
    // Gate messages, Prisma and Stripe errors can name internal state or schema: log the class only and answer generically.
    console.error("checkout failed:", (e as Error).name);
    return NextResponse.json({ error: "Checkout is unavailable right now. Please try again later." }, { status: 500 });
  }
}
