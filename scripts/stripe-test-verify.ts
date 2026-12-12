// Real Stripe TEST-mode verification (no browser). Refuses anything but a test key and anything but a local database
// (it creates a verification order). Prints no secrets.
// Usage: STRIPE_SECRET_KEY=sk_test_... DATABASE_URL=postgresql://...localhost.../smash_market npx tsx scripts/stripe-test-verify.ts
import Stripe from "stripe";
import { PrismaClient } from "@prisma/client";
import { syncStripeLedger, type StripeLedgerClient } from "../src/lib/finance/stripe-sync";
import { balances } from "../src/lib/finance/ledger";
import { sweepCheckoutReservations, checkoutWindow } from "../src/lib/payments/checkout-reservations";

async function main() {
  const key = process.env.STRIPE_SECRET_KEY ?? "";
  if (!key.startsWith("sk_test_")) throw new Error("refusing: not a Stripe test key");
  if (!/@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")) throw new Error("refusing: use a local database, not production");
  const stripe = new Stripe(key);
  const db = new PrismaClient();
  const report: Record<string, unknown> = {};

  // 1. A test card payment (Stripe's documented test card) and a partial refund.
  const pi = await stripe.paymentIntents.create({ amount: 1080, currency: "usd", payment_method: "pm_card_visa", automatic_payment_methods: { enabled: true, allow_redirects: "never" }, confirm: true, metadata: { smash: "verification" } });
  report.payment = pi.status;
  await db.order.create({ data: { number: `SM-VERIFY-${Date.now()}`, email: "verify@example.com", status: "PAID", subtotalCents: 1000, taxCents: 80, totalCents: 1080, shippingAddress: {}, stripePaymentIntent: pi.id } as never });
  const refund = await stripe.refunds.create({ payment_intent: pi.id, amount: 540 });
  report.refund = refund.status;

  // 2. A checkout session with SMASH's real parameters, held by a reservation, then expired in Stripe.
  const w = checkoutWindow();
  const key2 = `verify-${Date.now()}`;
  const session = await stripe.checkout.sessions.create({ mode: "payment", expires_at: w.expiresAtUnix, line_items: [{ price_data: { currency: "usd", unit_amount: 1500, product_data: { name: "Verification item" } }, quantity: 1 }], success_url: "https://example.com/s", cancel_url: "https://example.com/c", metadata: { smash_checkout: key2 } });
  report.sessionCreated = { status: session.status, expiresInMin: Math.round((session.expires_at * 1000 - Date.now()) / 60000) };
  const sup = await db.supplier.upsert({ where: { code: "verify-supplier" }, create: { code: "verify-supplier", name: "Verification", kind: "API", connectionStatus: "CONNECTED", enabled: false }, update: {} });
  await db.checkoutReservation.create({ data: { checkoutKey: key2, supplierId: sup.id, supplierCostCents: 700, shippingCents: 100, expiresAt: new Date(Date.now() - 1000), createdAt: new Date() } });
  const beforeExpire = await sweepCheckoutReservations(db, stripe as never); // no session id: found by metadata, still open
  await stripe.checkout.sessions.expire(session.id);
  await db.checkoutReservation.updateMany({ where: { checkoutKey: key2 }, data: { expiresAt: new Date(Date.now() - 1000) } });
  const afterExpire = await sweepCheckoutReservations(db, stripe as never);
  report.reservation = { beforeExpire, afterExpire, final: (await db.checkoutReservation.findFirst({ where: { checkoutKey: key2 } }))?.status };

  // 3. Books from Stripe's real balance transactions, compared with Stripe's real balance.
  const sync = await syncStripeLedger(db, stripe as unknown as StripeLedgerClient, "TEST", { maxPages: 50 });
  const b = await balances(db, "TEST");
  report.ledger = { booked: sync.booked, duplicates: sync.duplicates, review: sync.review, complete: sync.complete, matched: sync.matched, difference: sync.reconciled };
  report.thisPayment = await db.journalEntry.findMany({ where: { externalRef: pi.id }, select: { category: true, lines: { select: { account: true, debitCents: true, creditCents: true } } } });
  report.taxPayableNow = b.sales_tax_payable;

  // 4. Webhook signature: signed with Stripe's library and checked with SMASH's verifier.
  const { verifyWebhook } = await import("../src/lib/payments/stripe");
  const payload = JSON.stringify({ id: "evt_verify", object: "event", type: "checkout.session.expired", data: { object: { id: session.id } } });
  const secret = "whsec_verification_only";
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret });
  report.webhookSignature = verifyWebhook(payload, header, secret).id === "evt_verify" ? "valid signature accepted" : "failed";
  try { verifyWebhook(payload, header.replace(/v1=[a-f0-9]+/, "v1=00"), secret); report.webhookTamper = "ACCEPTED (bad)"; } catch { report.webhookTamper = "tampered signature rejected"; }

  console.log(JSON.stringify(report, null, 2));
  await db.$disconnect();
}
main().catch((e) => { console.error("verification failed:", e.message); process.exit(1); });
