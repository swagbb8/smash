import type { PrismaClient } from "@prisma/client";
import { brand } from "@/config/brand";
import { money } from "../format";
import type { Content, RenderContext } from "./layout";
import { siteUrl } from "./layout";
import type { EmailCategory } from "./types";

export interface TemplateDef<D = unknown> {
  label: string;
  category: EmailCategory;
  /** The body contains a secret link. It is scrubbed after sending through a real provider and after 24 hours in the dev outbox. */
  sensitive?: boolean;
  /** Footer line explaining why this person got the message. */
  reason: string;
  /** Reads fresh data at send time. Throws if the record is gone, which retries and finally dead-letters the message. */
  load(db: PrismaClient, payload: Record<string, unknown>): Promise<D>;
  /** Realistic sample data for the admin preview and test sends. Never real customer data. */
  sample(): D;
  content(d: D, ctx: RenderContext): Content;
}

const str = (v: unknown, name: string): string => {
  if (typeof v !== "string" || !v) throw new Error(`payload.${name} is required`);
  return v;
};
const trackUrl = () => `${siteUrl()}/track`;
const accountUrl = () => `${siteUrl()}/account`;
const when = (d: Date) => d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });

// ---------- order data ----------

interface OrderData {
  number: string;
  items: { title: string; option: string; qty: number; lineCents: number }[];
  subtotalCents: number; shippingCents: number; taxCents: number; discountCents: number; totalCents: number;
  couponCode: string | null;
  refundedCents: number;
  shipTo: string;
  name: string;
}

async function loadOrder(db: PrismaClient, orderId: string): Promise<OrderData> {
  const o = await db.order.findUniqueOrThrow({
    where: { id: orderId },
    include: { items: { include: { product: { select: { title: true } }, variant: { select: { optionLabel: true } } } } },
  });
  const a = (o.shippingAddress ?? {}) as Record<string, string | null | undefined>;
  const shipTo = [a.line1, a.line2, [a.city, a.state, a.postal_code].filter(Boolean).join(" "), a.country].filter(Boolean).join(", ");
  return {
    number: o.number,
    items: o.items.map((i) => ({ title: i.product.title, option: i.variant.optionLabel, qty: i.quantity, lineCents: i.unitPriceCents * i.quantity })),
    subtotalCents: o.subtotalCents, shippingCents: o.shippingCents, taxCents: o.taxCents, discountCents: o.discountCents, totalCents: o.totalCents,
    couponCode: o.couponCode, refundedCents: o.refundedCents, shipTo, name: String(a.name ?? ""),
  };
}

const sampleOrder = (): OrderData => ({
  number: "SM-20261207-A1B2C3",
  items: [
    { title: "Insulated Steel Bottle", option: "Black / 750 ml", qty: 1, lineCents: 2499 },
    { title: "USB-C Braided Cable", option: "2 m", qty: 2, lineCents: 1798 },
  ],
  subtotalCents: 4297, shippingCents: 499, taxCents: 0, discountCents: 300, totalCents: 4496, couponCode: "WELCOME", refundedCents: 0,
  shipTo: "123 Example Street, Springfield IL 62701, US", name: "Alex Sample",
});
const hello = (name: string) => (name ? `Hi ${name.split(" ")[0]},` : "Hi,");

function orderSummary(d: OrderData): Content["blocks"] {
  const rows: [string, string][] = [["Subtotal", money(d.subtotalCents)]];
  if (d.discountCents) rows.push([d.couponCode ? `Discount (${d.couponCode})` : "Discount", `-${money(d.discountCents)}`]);
  rows.push(["Shipping", d.shippingCents ? money(d.shippingCents) : "Free"]);
  if (d.taxCents) rows.push(["Tax", money(d.taxCents)]);
  rows.push(["Total", money(d.totalCents)]);
  return [
    { t: "list", rows: d.items.map((i) => ({ left: `${i.title}`, sub: `${i.option} · Qty ${i.qty}`, right: money(i.lineCents) })) },
    { t: "kv", rows },
  ];
}

// ---------- registry ----------

function def<D>(d: TemplateDef<D>): TemplateDef<unknown> {
  return d as unknown as TemplateDef<unknown>;
}

const orderConfirmation = def<OrderData>({
  label: "Order confirmation", category: "TRANSACTIONAL", reason: "You are receiving this because you placed an order.",
  load: (db, p) => loadOrder(db, str(p.orderId, "orderId")),
  sample: sampleOrder,
  content: (d) => ({
    subject: `Order ${d.number} confirmed`, preheader: `We received your payment of ${money(d.totalCents)}.`,
    heading: "Thanks for your order",
    blocks: [
      { t: "p", text: `${hello(d.name)} your payment went through and order ${d.number} is confirmed. We will email you again when it ships.` },
      { t: "h", text: "Your order" }, ...orderSummary(d),
      ...(d.shipTo ? [{ t: "kv" as const, rows: [["Shipping to", d.shipTo] as [string, string]] }] : []),
      { t: "button", label: "Track your order", url: trackUrl() },
      { t: "note", text: "To look up an order you will need the order number and the email address used at checkout." },
    ],
  }),
});

interface PaymentData { number: string; amountCents: number; late: boolean }
const paymentReceived = def<PaymentData>({
  label: "Payment received", category: "TRANSACTIONAL", reason: "You are receiving this because a payment was made on your order.",
  load: async (db, p) => {
    const o = await db.order.findUniqueOrThrow({ where: { id: str(p.orderId, "orderId") }, select: { number: true, totalCents: true } });
    return { number: o.number, amountCents: typeof p.amountCents === "number" ? p.amountCents : o.totalCents, late: p.late === true };
  },
  sample: () => ({ number: "SM-20261207-A1B2C3", amountCents: 4496, late: true }),
  content: (d) => ({
    subject: `Payment received for order ${d.number}`, preheader: `We received ${money(d.amountCents)}.`,
    heading: "Payment received",
    blocks: [
      { t: "p", text: `We received your payment of ${money(d.amountCents)} for order ${d.number}.` },
      ...(d.late ? [{ t: "p" as const, text: "Your checkout session had already expired when the payment arrived, so we are reviewing the order by hand. We will confirm it or refund you in full; you will not be charged for something we cannot ship." }] : []),
      { t: "button", label: "Check order status", url: trackUrl() },
    ],
  }),
});

interface ShipData { number: string; carrier: string | null; trackingNumber: string | null; partial: boolean }
const orderShipped = def<ShipData>({
  label: "Shipped (with tracking)", category: "TRANSACTIONAL", reason: "You are receiving this because an order of yours has shipped.",
  load: async (db, p) => {
    const so = await db.supplierOrder.findUniqueOrThrow({ where: { id: str(p.supplierOrderId, "supplierOrderId") }, include: { order: { select: { number: true, status: true } } } });
    return { number: so.order.number, carrier: so.carrier, trackingNumber: so.trackingNumber, partial: so.order.status === "PARTIALLY_SHIPPED" };
  },
  sample: () => ({ number: "SM-20261207-A1B2C3", carrier: "USPS", trackingNumber: "9400 1000 0000 0000 0000 00", partial: false }),
  content: (d) => ({
    subject: `Order ${d.number} has shipped`, preheader: d.trackingNumber ? `Tracking number ${d.trackingNumber}` : "Tracking details are on the way.",
    heading: d.partial ? "Part of your order has shipped" : "Your order is on its way",
    blocks: [
      { t: "p", text: d.partial ? `Some items from order ${d.number} are on their way. The rest will follow in a separate shipment, and you will get another email.` : `Order ${d.number} has shipped.` },
      { t: "kv", rows: [["Carrier", d.carrier ?? "Not reported yet"], ["Tracking number", d.trackingNumber ?? "Not available yet"]] },
      { t: "button", label: "Track your order", url: trackUrl() },
      { t: "note", text: d.trackingNumber ? "Carrier sites can take a day to show activity after a label is created." : "Tracking details appear on the tracking page as soon as the carrier reports them." },
    ],
  }),
});

const orderDelivered = def<{ number: string; items: { title: string; slug: string }[] }>({
  label: "Delivered", category: "TRANSACTIONAL", reason: "You are receiving this because an order of yours was delivered.",
  load: async (db, p) => {
    const o = await db.order.findUniqueOrThrow({
      where: { id: str(p.orderId, "orderId") },
      select: { number: true, items: { select: { product: { select: { title: true, slug: true } } }, take: 5 } },
    });
    const seen = new Set<string>();
    const items = o.items.flatMap((i) => (i.product && !seen.has(i.product.slug) && seen.add(i.product.slug) ? [{ title: i.product.title, slug: i.product.slug }] : []));
    return { number: o.number, items };
  },
  sample: () => ({ number: "SM-20261207-A1B2C3", items: [{ title: "Pet Toy Cotton Rope Ball", slug: "pet-toy-cotton-rope-ball" }] }),
  content: (d) => ({
    subject: `Order ${d.number} was delivered`, preheader: "Your order has arrived. Tell other shoppers what you think.",
    heading: "Your order was delivered",
    blocks: [
      { t: "p", text: `Order ${d.number} shows as delivered. If something is missing or not right, reply to this email or write to ${brand.supportEmail} with your order number and we will help.` },
      { t: "button", label: "View order", url: trackUrl() },
      ...(d.items.length
        ? [
            { t: "p" as const, text: "How did it turn out? A quick star rating helps other shoppers. Sign in with the email you ordered with, open the item, and leave a review:" },
            ...d.items.map((i) => ({ t: "button" as const, label: `Rate ${i.title.slice(0, 40)}`, url: `${siteUrl()}/product/${i.slug}#reviews-heading` })),
          ]
        : []),
    ],
  }),
});

interface RefundData { number: string; amountCents: number; remainingCents: number; reason: string | null; full: boolean }
const refundIssued = def<RefundData>({
  label: "Refund issued", category: "TRANSACTIONAL", reason: "You are receiving this because a refund was issued on your order.",
  load: async (db, p) => {
    const r = await db.refund.findUniqueOrThrow({ where: { id: str(p.refundId, "refundId") } });
    const o = await db.order.findUniqueOrThrow({ where: { id: r.orderId }, select: { number: true, totalCents: true, refundedCents: true } });
    return { number: o.number, amountCents: r.amountCents, remainingCents: o.totalCents - o.refundedCents, reason: r.reason, full: o.refundedCents >= o.totalCents };
  },
  sample: () => ({ number: "SM-20261207-A1B2C3", amountCents: 1799, remainingCents: 2697, reason: "Item arrived damaged", full: false }),
  content: (d) => ({
    subject: `Refund of ${money(d.amountCents)} for order ${d.number}`, preheader: "Your refund has been sent to your original payment method.",
    heading: "Your refund is on its way",
    blocks: [
      { t: "p", text: `We refunded ${money(d.amountCents)} for order ${d.number} to your original payment method. Banks usually post it within 5 to 10 business days.` },
      { t: "kv", rows: [["Refund amount", money(d.amountCents)], ...(d.reason ? [["Reason", d.reason] as [string, string]] : []), ["Order total remaining", d.full ? "Fully refunded" : money(d.remainingCents)]] },
      { t: "note", text: `Questions about this refund? Contact ${brand.supportEmail} and include the order number.` },
    ],
  }),
});

const orderCancelled = def<{ number: string; paidCents: number }>({
  label: "Order cancelled", category: "TRANSACTIONAL", reason: "You are receiving this because an order of yours was cancelled.",
  load: async (db, p) => {
    const o = await db.order.findUniqueOrThrow({ where: { id: str(p.orderId, "orderId") }, select: { number: true, totalCents: true, stripePaymentIntent: true } });
    return { number: o.number, paidCents: o.stripePaymentIntent ? o.totalCents : 0 };
  },
  sample: () => ({ number: "SM-20261207-A1B2C3", paidCents: 4496 }),
  content: (d) => ({
    subject: `Order ${d.number} was cancelled`, preheader: "Your order has been cancelled.",
    heading: "Your order was cancelled",
    blocks: [
      { t: "p", text: `Order ${d.number} has been cancelled and will not be shipped.` },
      ...(d.paidCents ? [{ t: "p" as const, text: `You paid ${money(d.paidCents)}. Any payment taken is returned to your original payment method; you will get a separate email when the refund is issued.` }] : [{ t: "p" as const, text: "You were not charged for this order." }]),
      { t: "note", text: `If this surprises you, contact ${brand.supportEmail}.` },
    ],
  }),
});

interface SupportReplyData { ticketNumber: string; subject: string; body: string }
const supportReply = def<SupportReplyData>({
  label: "Support reply", category: "TRANSACTIONAL", reason: "You are receiving this because you contacted our support team.",
  load: async (_db, p) => ({ ticketNumber: str(p.ticketNumber, "ticketNumber"), subject: str(p.subject, "subject"), body: str(p.body, "body") }),
  sample: () => ({ ticketNumber: "T-1001", subject: "Where is my order?", body: "Thanks for writing in. Your order shipped yesterday and the tracking number is on the order page." }),
  content: (d) => ({
    subject: `Re: ${d.subject} [${d.ticketNumber}]`, preheader: "A reply from our support team.",
    heading: "A reply from support",
    blocks: [
      ...d.body.split(/\n{2,}/).map((para) => ({ t: "p" as const, text: para })),
      { t: "note", text: `Reply to this email to continue the conversation. Ticket ${d.ticketNumber}.` },
    ],
  }),
});

interface ReturnData { number: string; steps: string[]; address: string | null; deadline: string | null }
const returnInstructions = def<ReturnData>({
  label: "Return instructions", category: "TRANSACTIONAL", reason: "You are receiving this because a return was requested for your order.",
  load: async (db, p) => {
    const o = await db.order.findUniqueOrThrow({ where: { id: str(p.orderId, "orderId") }, select: { number: true } });
    const steps = Array.isArray(p.steps) ? p.steps.filter((s): s is string => typeof s === "string") : [];
    return { number: o.number, steps, address: typeof p.address === "string" ? p.address : null, deadline: typeof p.deadline === "string" ? p.deadline : null };
  },
  sample: () => ({ number: "SM-20261207-A1B2C3", steps: ["Pack the item in its original packaging.", "Write the order number on the outside of the box.", "Drop it off with the carrier named on your return label."], address: "SMASH Returns, 100 Example Way, Springfield IL 62701", deadline: "January 15, 2027" }),
  content: (d) => ({
    subject: `Return instructions for order ${d.number}`, preheader: "Here is how to send your items back.",
    heading: "How to return your items",
    blocks: [
      { t: "p", text: `We approved a return for order ${d.number}.` },
      ...(d.steps.length
        ? [{ t: "list" as const, rows: d.steps.map((s, i) => ({ left: `${i + 1}. ${s}` })) }]
        : [{ t: "p" as const, text: `Please reply to this email or write to ${brand.supportEmail} with your order number. Do not ship anything until we confirm the return address, so your package does not go to the wrong place.` }]),
      ...(d.address ? [{ t: "kv" as const, rows: [["Send to", d.address] as [string, string]] }] : []),
      ...(d.deadline ? [{ t: "p" as const, text: `Please send the items back by ${d.deadline}.` }] : []),
      { t: "note", text: "We issue the refund once the return is received and checked." },
    ],
  }),
});

type SubEvent = "STARTED" | "PAUSED" | "RESUMED" | "CANCELLED";
interface SubData { event: SubEvent; product: string; option: string; intervalDays: number; priceCents: number; nextRun: string | null }
const SUB_COPY: Record<SubEvent, { subject: string; heading: string; body: (d: SubData) => string }> = {
  STARTED: { subject: "Your subscription is set up", heading: "Subscription confirmed", body: (d) => `You subscribed to ${d.product} (${d.option}), delivered every ${d.intervalDays} days at ${money(d.priceCents)} each. Nothing has been charged yet${d.nextRun ? `; your first cycle is due ${d.nextRun}` : ""}.` },
  PAUSED: { subject: "Your subscription is paused", heading: "Subscription paused", body: (d) => `Your subscription to ${d.product} (${d.option}) is paused. Nothing will be ordered or charged until you resume it.` },
  RESUMED: { subject: "Your subscription is active again", heading: "Subscription resumed", body: (d) => `Your subscription to ${d.product} (${d.option}) is active again${d.nextRun ? `. The next cycle is due ${d.nextRun}` : ""}.` },
  CANCELLED: { subject: "Your subscription is cancelled", heading: "Subscription cancelled", body: (d) => `Your subscription to ${d.product} (${d.option}) is cancelled. You will not be charged again for it.` },
};
const subscriptionNotice = def<SubData>({
  label: "Subscription notice", category: "TRANSACTIONAL", reason: "You are receiving this because of a change to your subscription.",
  load: async (db, p) => {
    const s = await db.subscription.findUniqueOrThrow({ where: { id: str(p.subscriptionId, "subscriptionId") }, include: { variant: { select: { optionLabel: true, product: { select: { title: true } } } } } });
    const event = str(p.event, "event") as SubEvent;
    if (!(event in SUB_COPY)) throw new Error(`unknown subscription event ${event}`);
    return { event, product: s.variant.product.title, option: s.variant.optionLabel, intervalDays: s.interval, priceCents: s.priceCents, nextRun: event === "STARTED" || event === "RESUMED" ? when(s.nextRunAt) : null };
  },
  sample: () => ({ event: "STARTED", product: "Insulated Steel Bottle", option: "Black / 750 ml", intervalDays: 30, priceCents: 2374, nextRun: "January 6, 2027" }),
  content: (d) => ({
    subject: SUB_COPY[d.event].subject, preheader: SUB_COPY[d.event].heading,
    heading: SUB_COPY[d.event].heading,
    blocks: [{ t: "p", text: SUB_COPY[d.event].body(d) }, { t: "button", label: "Manage subscription", url: accountUrl() }],
  }),
});

interface LinkData { url: string; name: string; hours: number }
const passwordReset = def<LinkData>({
  label: "Password reset", category: "TRANSACTIONAL", sensitive: true, reason: "You are receiving this because a password reset was requested for this address.",
  load: async (_db, p) => ({ url: `${siteUrl()}/account/reset?token=${encodeURIComponent(str(p.token, "token"))}`, name: typeof p.name === "string" ? p.name : "", hours: typeof p.hours === "number" ? p.hours : 1 }),
  sample: () => ({ url: `${siteUrl()}/account/reset?token=SAMPLE-TOKEN-NOT-VALID`, name: "Alex Sample", hours: 1 }),
  content: (d) => ({
    subject: `Reset your ${brand.name} password`, preheader: `This link works once and expires in ${d.hours} hour${d.hours === 1 ? "" : "s"}.`,
    heading: "Reset your password",
    blocks: [
      { t: "p", text: `${hello(d.name)} someone asked to reset the password for your ${brand.name} account. Use the button below to choose a new one. The link works once and expires in ${d.hours} hour${d.hours === 1 ? "" : "s"}.` },
      { t: "button", label: "Choose a new password", url: d.url },
      { t: "note", text: "If you did not ask for this, ignore this email. Your password stays the same and nobody can use this link without access to your inbox." },
    ],
  }),
});

const passwordChanged = def<{ name: string }>({
  label: "Password changed (security notice)", category: "TRANSACTIONAL", reason: "You are receiving this because the password on your account changed.",
  load: async (db, p) => ({ name: (await db.customer.findUniqueOrThrow({ where: { id: str(p.customerId, "customerId") }, select: { name: true } })).name ?? "" }),
  sample: () => ({ name: "Alex Sample" }),
  content: (d) => ({
    subject: `Your ${brand.name} password was changed`, preheader: "If this was not you, act now.",
    heading: "Your password was changed",
    blocks: [
      { t: "p", text: `${hello(d.name)} the password on your ${brand.name} account was just changed, and every device was signed out.` },
      { t: "p", text: `If you did this, no action is needed. If you did not, reset your password again right away and contact ${brand.supportEmail}.` },
      { t: "button", label: "Reset password", url: `${accountUrl()}/forgot` },
    ],
  }),
});

const emailVerification = def<LinkData>({
  label: "Email verification", category: "TRANSACTIONAL", sensitive: true, reason: "You are receiving this because this address was used to create an account.",
  load: async (_db, p) => ({ url: `${siteUrl()}/account/verify?token=${encodeURIComponent(str(p.token, "token"))}`, name: typeof p.name === "string" ? p.name : "", hours: typeof p.hours === "number" ? p.hours : 48 }),
  sample: () => ({ url: `${siteUrl()}/account/verify?token=SAMPLE-TOKEN-NOT-VALID`, name: "Alex Sample", hours: 48 }),
  content: (d) => ({
    subject: `Confirm your email for ${brand.name}`, preheader: "One tap to confirm this address.",
    heading: "Confirm your email address",
    blocks: [
      { t: "p", text: `${hello(d.name)} please confirm that this is your email address so we can reach you about orders and account security. The link works once and expires in ${d.hours} hours.` },
      { t: "button", label: "Confirm my email", url: d.url },
      { t: "note", text: "If you did not create an account, ignore this email and nothing will happen." },
    ],
  }),
});

const welcome = def<{ name: string }>({
  label: "Welcome", category: "NOTIFICATION", reason: "You are receiving this because you created an account.",
  load: async (db, p) => ({ name: (await db.customer.findUniqueOrThrow({ where: { id: str(p.customerId, "customerId") }, select: { name: true } })).name ?? "" }),
  sample: () => ({ name: "Alex Sample" }),
  content: (d) => ({
    subject: `Welcome to ${brand.name}`, preheader: brand.tagline,
    heading: `Welcome to ${brand.name}`,
    blocks: [
      { t: "p", text: `${hello(d.name)} your account is ready. Your orders, subscriptions and saved items live in one place.` },
      { t: "button", label: "Start shopping", url: `${siteUrl()}/shop` },
      { t: "note", text: `Questions any time: ${brand.supportEmail}.` },
    ],
  }),
});

// ---------- admin alerts (payload-only; no database reads) ----------

interface AlertData { title: string; summary: string; details: [string, string][]; url: string | null }
function alertTemplate(label: string, sample: AlertData) {
  return def<AlertData>({
    label, category: "ADMIN", reason: "Internal alert for the store owner. Alert address is set under Admin > Email.",
    load: async (_db, p) => ({
      title: str(p.title, "title"), summary: str(p.summary, "summary"),
      details: Array.isArray(p.details) ? (p.details as unknown[]).filter((r): r is [string, string] => Array.isArray(r) && r.length === 2).map(([k, v]) => [String(k), String(v)] as [string, string]) : [],
      url: typeof p.url === "string" ? p.url : null,
    }),
    sample: () => sample,
    content: (d) => ({
      subject: `[${brand.name} alert] ${d.title}`, preheader: d.summary,
      heading: d.title,
      blocks: [{ t: "p", text: d.summary }, ...(d.details.length ? [{ t: "kv" as const, rows: d.details }] : []), ...(d.url ? [{ t: "button" as const, label: "Open in admin", url: d.url }] : [])],
    }),
  });
}
const adminJobFailure = alertTemplate("Admin alert: job failure", { title: "Job failed: tracking", summary: "The tracking job reported an error while running.", details: [["Job", "tracking"], ["Error", "cj:1234 timeout"], ["Time (UTC)", "2026-12-07 03:10"]], url: `${siteUrl()}/admin/settings` });
const adminRecall = alertTemplate("Admin alert: recall", { title: "Recall matched a listed product", summary: "A product on the storefront matches a new recall notice. It has been unpublished; review before relisting.", details: [["Product", "Example Space Heater"], ["Source", "CPSC"], ["Recall id", "26-123"]], url: `${siteUrl()}/admin/products` });
const adminLowMargin = alertTemplate("Admin alert: low margin", { title: "Order sold below the margin floor", summary: "An order's estimated profit is below the configured minimum.", details: [["Order", "SM-20261207-A1B2C3"], ["Estimated profit", "$0.42"], ["Minimum", "$2.00"]], url: `${siteUrl()}/admin/orders` });
const adminStuckOrder = alertTemplate("Admin alert: stuck order", { title: "Order stuck before shipping", summary: "A paid order has not progressed for more than the allowed time.", details: [["Order", "SM-20261207-A1B2C3"], ["Status", "PAID"], ["Paid", "30 hours ago"]], url: `${siteUrl()}/admin/orders` });

const ownerAlert = alertTemplate("Owner alert: needs attention", { title: "Job dead-lettered: fulfil", summary: "Job \"fulfil\" failed 6 times in a row and was stopped. Automatic runs are off until you retry it.", details: [["What", "job.dead"], ["Times seen", "1"], ["Last seen (UTC)", "2026-12-07 03:10"]], url: `${siteUrl()}/admin/automation` });
// Same payload shape as the other alerts, but the subject says what the owner must do.
const ownerAlertTpl = def<AlertData>({ ...(ownerAlert as unknown as TemplateDef<AlertData>), label: "Owner alert: needs attention", content: (d) => ({
  subject: `[${brand.name}] Needs your attention: ${d.title}`.slice(0, 150), preheader: d.summary.slice(0, 120), heading: d.title,
  blocks: [{ t: "p", text: d.summary }, ...(d.details.length ? [{ t: "kv" as const, rows: d.details }] : []), ...(d.url ? [{ t: "button" as const, label: "Open the automation page", url: d.url }] : []),
    { t: "note", text: "You get one email like this per problem every 6 hours at most, and only for things that need a decision. Minor issues arrive in the daily digest." }],
}) });

interface DigestData { day: string; count: number; items: { title: string; message: string; seen: string }[]; url: string | null }
const ownerDigest = def<DigestData>({
  label: "Owner daily digest", category: "ADMIN", reason: "Daily summary of minor issues for the store owner. Change the address under Admin > Email.",
  load: async (_db, p) => ({ day: str(p.day, "day"), count: Number(p.count) || 0, items: Array.isArray(p.items) ? (p.items as DigestData["items"]) : [], url: typeof p.url === "string" ? p.url : null }),
  sample: () => ({ day: "2026-12-07", count: 2, items: [{ title: "fulfil", message: "Job \"fulfil\" has failed 3 times in a row.", seen: "3" }, { title: "Order SM-1", message: "Supplier order has not shipped after 7 days.", seen: "1" }], url: `${siteUrl()}/admin/automation` }),
  content: (d) => ({
    subject: `[${brand.name}] Daily digest: ${d.count} minor issue${d.count === 1 ? "" : "s"}`, preheader: "Nothing urgent. Here is what to look at when you have a minute.",
    heading: `${d.count} minor issue${d.count === 1 ? "" : "s"} to review`,
    blocks: [{ t: "p", text: `None of these need action right now, but they have been showing up (${d.day}).` },
      { t: "list", rows: d.items.map((i) => ({ left: i.title, sub: i.message, right: `x${i.seen}` })) },
      ...(d.url ? [{ t: "button" as const, label: "Open the automation page", url: d.url }] : [])],
  }),
});

export const TEMPLATES = {
  order_confirmation: orderConfirmation,
  payment_received: paymentReceived,
  order_shipped: orderShipped,
  order_delivered: orderDelivered,
  refund_issued: refundIssued,
  order_cancelled: orderCancelled,
  return_instructions: returnInstructions,
  support_reply: supportReply,
  subscription_notice: subscriptionNotice,
  password_reset: passwordReset,
  password_changed: passwordChanged,
  email_verification: emailVerification,
  welcome,
  admin_job_failure: adminJobFailure,
  admin_recall: adminRecall,
  admin_low_margin: adminLowMargin,
  admin_stuck_order: adminStuckOrder,
  owner_alert: ownerAlertTpl,
  owner_digest: ownerDigest,
} as const satisfies Record<string, TemplateDef<unknown>>;

export type TemplateName = keyof typeof TEMPLATES;
export const TEMPLATE_NAMES = Object.keys(TEMPLATES) as TemplateName[];
export const isTemplateName = (s: string): s is TemplateName => s in TEMPLATES;
