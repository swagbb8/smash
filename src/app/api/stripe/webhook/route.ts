import { refreshStoredIntegrations } from "@/lib/ops/stored-config";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { verifyWebhook } from "@/lib/payments/stripe";
import { handleStripeEvent } from "@/lib/payments/stripe-events";
import { getActiveAdapters, getControls } from "@/lib/runtime";
import { submitOrderToSuppliers } from "@/lib/automation/fulfillment";

/**
 * Verifies the signature, then records and processes the event once. Returns 500 on a failed attempt
 * and 409 when another delivery holds the event, so Stripe redelivers. The worker retries too.
 */
export async function POST(req: Request) {
  const raw = await req.text();
  const sig = req.headers.get("stripe-signature") ?? "";
  let event;
  try {
    await refreshStoredIntegrations();
    event = verifyWebhook(raw, sig);
  } catch {
    // The signature library's wording is not returned: it can name the expected secret format.
    return NextResponse.json({ error: "invalid signature" }, { status: 400 });
  }
  const result = await handleStripeEvent(db, event, {
    fulfil: async (orderId) => {
      const [controls, adapters] = await Promise.all([getControls(), getActiveAdapters()]);
      return submitOrderToSuppliers(db, orderId, adapters, controls);
    },
  });
  const status = result.status === "FAILED" ? 500 : result.status === "BUSY" ? 409 : 200;
  // The detail text stays in WebhookEvent.error; the response carries only the status.
  return NextResponse.json({ received: true, status: result.status }, { status });
}
