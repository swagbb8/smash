import { NextResponse } from "next/server";
import type Stripe from "stripe";
import { db } from "@/lib/db";
import { verifyWebhook } from "@/lib/payments/stripe";
import { markOrderPaid, expireOrder } from "@/lib/payments/orders";
import { getActiveAdapters, getControls } from "@/lib/runtime";
import { submitOrderToSuppliers } from "@/lib/automation/fulfillment";
import { recordStripeFee } from "@/lib/finance/profit";


export async function POST(req: Request) {
  const raw = await req.text();
  const sig = req.headers.get("stripe-signature") ?? "";
  let event: Stripe.Event;
  try {
    event = verifyWebhook(raw, sig);
  } catch (e) {
    return NextResponse.json({ error: `invalid signature: ${(e as Error).message}` }, { status: 400 });
  }
  // Record every event for audit and idempotency.
  await db.auditLog.create({ data: { actor: "stripe", action: event.type, detail: { id: event.id } } });

  if (event.type === "checkout.session.completed") {
    const session = event.data.object as Stripe.Checkout.Session;
    if (session.payment_status === "paid") {
      const res = await markOrderPaid(db, session);
      if (res?.changed) {
        // Fulfilment is gated by owner controls inside submitOrderToSuppliers.
        const [controls, adapters] = await Promise.all([getControls(), getActiveAdapters()]);
        await submitOrderToSuppliers(db, res.orderId, adapters, controls);
      }
    }
  } else if (event.type === "checkout.session.expired") {
    await expireOrder(db, (event.data.object as Stripe.Checkout.Session).id);
  } else if (event.type === "charge.succeeded") {
    // Replaces the estimated card fee with Stripe's actual fee, but only when the event carries it.
    const charge = event.data.object as Stripe.Charge;
    const pi = typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id;
    if (pi) await recordStripeFee(db, pi, charge.balance_transaction);
  }
  return NextResponse.json({ received: true });
}
