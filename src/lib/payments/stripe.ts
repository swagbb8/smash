import Stripe from "stripe";

export type StripeMode = "test" | "live" | "none";

export function stripeMode(key = process.env.STRIPE_SECRET_KEY): StripeMode {
  if (!key || key.includes("REPLACE_ME")) return "none";
  if (key.startsWith("sk_test_") || key.startsWith("rk_test_")) return "test";
  if (key.startsWith("sk_live_") || key.startsWith("rk_live_")) return "live";
  return "none";
}

let client: Stripe | null = null;

/** Returns a Stripe client, or throws a clear configuration error. Never silently falls back to live. */
export function getStripe(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY;
  const mode = stripeMode(key);
  if (mode === "none") throw new Error("Stripe not configured: set STRIPE_SECRET_KEY to a test key (sk_test_...)");
  if (!client) client = new Stripe(key!);
  return client;
}

export function verifyWebhook(rawBody: string, signature: string, secret = process.env.STRIPE_WEBHOOK_SECRET ?? ""): Stripe.Event {
  if (!secret || secret.includes("REPLACE_ME")) throw new Error("STRIPE_WEBHOOK_SECRET not configured");
  return Stripe.webhooks.constructEvent(rawBody, signature, secret);
}
