import { refreshStoredIntegrations } from "@/lib/ops/stored-config";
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
import { checkoutIdempotencyKey, withIdempotencyRetry } from "@/lib/payments/idempotency";
import { reserveCheckoutFunding } from "@/lib/automation/supplier-payments";
import { bindReservations, checkoutWindow, noteReservations } from "@/lib/payments/checkout-reservations";
import { getActiveAdapters } from "@/lib/runtime";


/** Creates a Stripe Checkout Session. Test mode unless the owner has explicitly enabled live checkout. */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return NextResponse.json({ error: "Request refused." }, { status: 403 });
  try {
    const controls = await getControls();
    // Keys saved in the setup wizard live in the database: load them before the gate, or the first checkout on a fresh
    // server instance is refused as "Stripe is not configured" (found by the local test purchase, Dec 12).
    await refreshStoredIntegrations();
    assertCheckoutAllowed(controls);
    const vid = await visitorId();
    const cart = await getCartLines(vid);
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
    await refreshStoredIntegrations();
    const stripe = getStripe({ allowLive: controls.liveCheckoutEnabled });
    // A double click or a resubmitted form sends the same cart twice. The same idempotency key makes Stripe return
    // the same session (and coupon) instead of a second one, so the customer can never hold two open checkouts.
    // One session per cart per 30-minute window, so the parameters (including expires_at) are identical for a key.
    const window = checkoutWindow();
    const key = `${checkoutIdempotencyKey({ visitorId: vid, customerId: customer?.id ?? null, prepared })}-${window.bucket}`;
    // Hold the supplier wallet funds for this cart before Stripe can take the customer's money.
    const funding = await reserveCheckoutFunding(db, prepared.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })), {
      checkoutKey: key, visitorId: vid, customerId: customer?.id ?? null, expiresAt: window.holdUntil, loadAdapters: () => getActiveAdapters(db),
    });
    if (!funding.ok) throw new CustomerFacingError("Checkout is paused for a few minutes. Please try again shortly.");
    const discounts = prepared.discountCents > 0
      ? [{ coupon: (await withIdempotencyRetry(() => stripe.coupons.create({ amount_off: prepared.discountCents, currency: brand.currency, duration: "once", name: prepared.couponCode ?? "Discount" }, { idempotencyKey: `coupon-${key}` }))).id }]
      : undefined;
    // SITE_URL is read at run time (Cloud Run sets it after deploy); NEXT_PUBLIC_SITE_URL is baked in at build time.
    // Without either, use the address this request came in on rather than localhost.
    const site = (process.env.SITE_URL || process.env.NEXT_PUBLIC_SITE_URL || new URL(req.url).origin).replace(/\/$/, "");
    const params = {
      mode: "payment" as const,
      expires_at: window.expiresAtUnix,
      line_items: toStripeLineItems(prepared),
      success_url: `${site}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${site}/checkout/cancel`,
      shipping_address_collection: { allowed_countries: ["US"] },
      customer_creation: "if_required",
      discounts,
      ...stripeTaxParams(prepared),
      // cart: lets the payment webhook empty the purchased lines from this visitor's cart.
      // smash_checkout: the permanent checkout attempt id, so a session whose response was lost can be found again.
      metadata: { brand: brand.name, smash_checkout: key, ...(vid ? { cart: vid } : {}) },
    };
    const create = () => withIdempotencyRetry(() => stripe.checkout.sessions.create(params, { idempotencyKey: `checkout-${key}` }));
    let session: Awaited<ReturnType<typeof create>>;
    try {
      session = await create();
    } catch (first) {
      // The session may exist even though the call failed. The same key and parameters return it if it does.
      try { session = await create(); } catch {
        await noteReservations(db, key, "checkout session creation failed; held until its expiry time").catch(() => {});
        throw first;
      }
    }
    await bindReservations(db, key, session.id, session.expires_at ?? window.expiresAtUnix);
    try {
      await createPendingOrder(db, prepared, "pending@checkout", session.id, customer?.id ?? null);
    } catch (e) {
      // The same session came back for a repeated submit: its order already exists, so reuse it.
      if ((e as { code?: string }).code !== "P2002") throw e;
    }
    return NextResponse.redirect(session.url!, 303);
  } catch (e) {
    if (e instanceof CustomerFacingError) return NextResponse.json({ error: e.message }, { status: 400 });
    // Gate messages, Prisma and Stripe errors can name internal state or schema: log the class only and answer generically.
    console.error("checkout failed:", (e as Error).name, (e as { code?: string }).code ?? "", (e as Error).message?.slice(0, 200));
    return NextResponse.json({ error: "Checkout is unavailable right now. Please try again later." }, { status: 500 });
  }
}
