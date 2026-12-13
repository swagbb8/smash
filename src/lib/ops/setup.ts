import type { PrismaClient } from "@prisma/client";
import { SUPPLIER_DEFINITIONS } from "../supplier/definitions";
import { isLiveStripeKey, isValidSecretsKey, weakAdminPassword } from "./env";
import { integrationView } from "./integrations";
import { stripeMode } from "../payments/stripe";

// Setup wizard domain logic: stored answers, the launch checklist, and the gated "Activate business" action.
// Honesty rule: an item is "done" only when there is evidence (a stored value, a successful provider call,
// a recorded backup). Owner decisions are labelled as decisions, never as verified facts.

export type ItemStatus = "done" | "todo" | "warn";
export type Mode = "test" | "live";
export interface ChecklistItem { id: string; step: string; label: string; status: ItemStatus; detail: string; requiredFor: Mode[] }

export interface Identity { legalName: string; brandName: string; supportEmail: string; address: string; country: string }
export interface TaxChoice { mode: "undecided" | "stripe_tax" | "rate_table" | "not_collecting"; registeredStates: string; note: string }
export interface ShippingChoice { mode: "undecided" | "flat" | "free_over" | "supplier_quote"; flatDollars: string; freeOverDollars: string }

const KEYS = { identity: "identity", tax: "tax", shipping: "shipping", legal: "legalReviewed" } as const;

export async function getSetting<T>(db: PrismaClient, key: string): Promise<T | null> {
  const row = await db.setupSetting.findUnique({ where: { key } });
  return (row?.value as T | undefined) ?? null;
}
export async function putSetting(db: PrismaClient, key: string, value: unknown) {
  await db.setupSetting.upsert({ where: { key }, create: { key, value: value as object }, update: { value: value as object } });
}

export function validateIdentity(i: Partial<Identity>): Identity {
  const t = (v?: string) => (v ?? "").trim();
  const out = { legalName: t(i.legalName), brandName: t(i.brandName), supportEmail: t(i.supportEmail), address: t(i.address), country: t(i.country) || "US" };
  if (!out.legalName) throw new Error("Legal business name is required");
  if (!out.brandName) throw new Error("Store name is required");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.supportEmail)) throw new Error("A valid support email is required");
  // A mailing address is optional: it is not shown on the site, and transactional receipts do not require one.
  if (out.address && out.address.length < 10) throw new Error("Enter the full mailing address, or leave it empty");
  if (out.supportEmail.endsWith("@example.com")) throw new Error("support@example.com is the placeholder; use a real address");
  return out;
}

export async function saveIdentity(db: PrismaClient, input: Partial<Identity>) {
  const v = validateIdentity(input);
  await putSetting(db, KEYS.identity, v);
  const { refreshBrand } = await import("./brand-runtime");
  await refreshBrand(db, true);
  await db.auditLog.create({ data: { actor: "owner", action: "setup.identity.saved", detail: { fields: Object.keys(v) } } });
}

export async function saveTax(db: PrismaClient, input: Partial<TaxChoice>) {
  const mode = input.mode;
  if (!mode || !["stripe_tax", "rate_table", "not_collecting"].includes(mode)) throw new Error("Choose a tax option");
  const registeredStates = (input.registeredStates ?? "").toUpperCase().replace(/[^A-Z,\s]/g, "").trim();
  if (mode !== "not_collecting" && !registeredStates) throw new Error("List the states where you are registered to collect sales tax (for example IL)");
  await putSetting(db, KEYS.tax, { mode, registeredStates, note: (input.note ?? "").slice(0, 500) } satisfies TaxChoice);
  await db.auditLog.create({ data: { actor: "owner", action: "setup.tax.saved", detail: { mode } } });
}

export async function saveShipping(db: PrismaClient, input: Partial<ShippingChoice>) {
  const mode = input.mode;
  if (!mode || !["flat", "free_over", "supplier_quote"].includes(mode)) throw new Error("Choose a shipping option");
  const money = (s?: string) => { const n = Number(s); return Number.isFinite(n) && n >= 0 ? n.toFixed(2) : ""; };
  const flat = money(input.flatDollars);
  const freeOver = money(input.freeOverDollars);
  if (mode !== "supplier_quote" && !flat) throw new Error("Enter the flat shipping charge in dollars");
  if (mode === "free_over" && !freeOver) throw new Error("Enter the order total above which shipping is free");
  await putSetting(db, KEYS.shipping, { mode, flatDollars: flat, freeOverDollars: freeOver } satisfies ShippingChoice);
  await db.auditLog.create({ data: { actor: "owner", action: "setup.shipping.saved", detail: { mode } } });
}

export async function setLegalReviewed(db: PrismaClient, reviewed: boolean) {
  await putSetting(db, KEYS.legal, { reviewed, at: new Date().toISOString() });
  await db.auditLog.create({ data: { actor: "owner", action: "setup.legal.reviewed", detail: { reviewed } } });
}

/** Which Stripe mode is actually in effect: the host env or a stored key, whichever the app will use. */
export async function effectiveStripeMode(db: PrismaClient, env: Record<string, string | undefined> = process.env): Promise<"none" | "test" | "live"> {
  const fromEnv = stripeMode(env.STRIPE_SECRET_KEY);
  if (fromEnv !== "none") return fromEnv;
  const row = await db.integrationConfig.findUnique({ where: { code: "stripe" } });
  return row?.mode === "test" || row?.mode === "live" ? row.mode : "none";
}

export async function buildChecklist(db: PrismaClient, env: Record<string, string | undefined> = process.env, now = new Date()): Promise<ChecklistItem[]> {
  const items: ChecklistItem[] = [];
  const add = (id: string, step: string, label: string, status: ItemStatus, detail: string, requiredFor: Mode[] = ["test", "live"]) => items.push({ id, step, label, status, detail, requiredFor });

  // Host configuration (things the wizard cannot change: they live in the host's secret store)
  add("secrets-key", "host", "SECRETS_KEY is set", isValidSecretsKey(env.SECRETS_KEY) ? "done" : "todo", isValidSecretsKey(env.SECRETS_KEY) ? "Credentials can be encrypted." : "Set a 32-byte base64 SECRETS_KEY in the host's secret store. Nothing below can be saved without it.");
  const pw = weakAdminPassword(env.ADMIN_PASSWORD);
  add("admin-password", "host", "Owner password is strong", pw ? "todo" : "done", pw ?? "Unique and long enough.");
  add("site-url", "host", "Public site URL is https", /^https:\/\//.test(env.NEXT_PUBLIC_SITE_URL ?? "") ? "done" : "todo", env.NEXT_PUBLIC_SITE_URL ? `NEXT_PUBLIC_SITE_URL is ${env.NEXT_PUBLIC_SITE_URL}` : "Set NEXT_PUBLIC_SITE_URL to your https address.", ["live"]);
  add("store-mode", "host", "STORE_MODE=production (hides sandbox products)", env.STORE_MODE === "production" ? "done" : "todo", env.STORE_MODE === "production" ? "Sandbox products are hidden." : "Sandbox (MOCK) products are still visible to shoppers.", ["live"]);
  const hb = await db.opsHeartbeat.findUnique({ where: { name: "worker" } });
  const workerAlive = !!hb && now.getTime() - hb.beatAt.getTime() < 10 * 60_000;
  const cronOk = !!env.CRON_SECRET && env.CRON_SECRET.length >= 32;
  add("cron-or-worker", "host", "Something runs the automation jobs", workerAlive || cronOk ? "done" : "warn", workerAlive ? "The worker reported a heartbeat in the last 10 minutes." : cronOk ? "CRON_SECRET is set, so a scheduler can call /api/cron. Confirm the schedule really exists: the Alerts page shows the last job run." : "No worker heartbeat and no valid CRON_SECRET: paid orders will not be sent to suppliers.", ["live"]);

  // Store identity
  const identity = await getSetting<Identity>(db, KEYS.identity);
  add("identity", "identity", "Store identity saved", identity ? "done" : "todo", identity ? `${identity.legalName} (${identity.supportEmail}). The storefront and emails use this store name and support email within a minute; logo and colours come from NEXT_PUBLIC_BRAND_* at build time.` : "Legal name, store name, support email and mailing address.");

  // Suppliers
  const real = await db.supplier.findMany({ where: { kind: { not: "MOCK" } } });
  const live = real.filter((s) => s.enabled && s.connectionStatus === "CONNECTED");
  add("supplier", "suppliers", "A real supplier is connected and enabled", live.length > 0 ? "done" : "todo", live.length > 0 ? `Connected: ${live.map((s) => s.name).join(", ")}.` : real.length > 0 ? "Credentials are saved but no supplier has passed a connection test and been enabled." : "Only the sandbox exists. Sign up with a supplier and enter its credentials.");

  // Stripe
  const stripe = await db.integrationConfig.findUnique({ where: { code: "stripe" } });
  const hostKey = stripeMode(env.STRIPE_SECRET_KEY);
  const mode = await effectiveStripeMode(db, env);
  if (hostKey !== "none") add("stripe-key", "stripe", "Stripe key configured", "done", `Set by the host (${hostKey} mode). The wizard cannot test host-set keys; use a real test checkout.`);
  else if (!stripe?.encryptedCredentials) add("stripe-key", "stripe", "Stripe key configured", "todo", "Paste your Stripe TEST secret key.");
  else add("stripe-key", "stripe", "Stripe key verified", stripe.status === "VERIFIED" ? "done" : "warn", stripe.status === "VERIFIED" ? (stripe.lastTestMessage ?? "Verified.") : stripe.status === "FAILED" ? `Test failed: ${stripe.lastTestMessage}` : "Saved but not yet tested. Press Test.");
  const hasWebhook = !!env.STRIPE_WEBHOOK_SECRET || !!(stripe?.encryptedCredentials && (await integrationView(db, "stripe")).fields.find((f) => f.key === "webhookSecret")?.saved);
  add("stripe-webhook", "stripe", "Stripe webhook secret saved", hasWebhook ? "done" : "todo", hasWebhook ? "Saved. It is proven only when Stripe delivers a signed event (next line)." : "Without it, paid orders are never confirmed.");
  const delivered = await db.webhookEvent.count({ where: { source: "stripe", status: { in: ["PROCESSED", "IGNORED"] } } });
  add("stripe-delivery", "stripe", "Stripe has delivered a signed webhook", delivered > 0 ? "done" : "warn", delivered > 0 ? `${delivered} signed event(s) processed.` : "None yet. Run a test checkout (card 4242 4242 4242 4242) or `stripe trigger checkout.session.completed`.");

  // Email (recommended, required for live because customers need receipts and password resets)
  const email = await db.integrationConfig.findUnique({ where: { code: "email" } });
  add("email", "email", "Email provider verified", email?.status === "VERIFIED" ? "done" : "warn", email?.status === "VERIFIED" ? (email.lastTestMessage ?? "Verified.") : email ? `Status ${email.status}${email.lastTestMessage ? `: ${email.lastTestMessage}` : ""}` : "Not configured. Customers will not receive order emails or password resets.", ["live"]);

  // Tax / shipping decisions
  const tax = await getSetting<TaxChoice>(db, KEYS.tax);
  add("tax", "tax", "Sales tax decision recorded", tax ? "done" : "todo", tax ? `Decision: ${tax.mode.replace("_", " ")}${tax.registeredStates ? ` (${tax.registeredStates})` : ""}. This is your decision on record, not a tax-compliance check.` : "Decide how you will handle sales tax. Get advice from an accountant.", ["live"]);
  const ship = await getSetting<ShippingChoice>(db, KEYS.shipping);
  add("shipping", "tax", "Shipping rule recorded", ship ? "done" : "todo", ship ? `Decision: ${ship.mode.replace("_", " ")}.` : "Choose how shipping is charged.", ["live"]);

  // Safety limits
  const c = await db.controlSettings.findUnique({ where: { id: "singleton" } });
  const capsSet = !!c && c.perOrderSupplierCapCents > 0 && c.dailySupplierSpendCapCents > 0;
  add("caps", "limits", "Supplier spend caps set", capsSet ? "done" : "todo", capsSet ? `Per order $${(c!.perOrderSupplierCapCents / 100).toFixed(2)}, per day $${(c!.dailySupplierSpendCapCents / 100).toFixed(2)}.` : "A cap of $0 blocks all supplier spending. Set both caps before going live.", ["live"]);

  // Backups
  const day = 24 * 3_600_000;
  const b = await db.backupRun.findFirst({ where: { kind: "backup", ok: true }, orderBy: { finishedAt: "desc" } });
  add("backup", "launch", "A backup ran in the last 26 hours", b && now.getTime() - b.finishedAt.getTime() < 26 * 3_600_000 ? "done" : "todo", b ? `Last successful backup: ${b.finishedAt.toISOString()}.` : "No backup recorded. See docs/deploy/BACKUPS.md.", ["live"]);
  const r = await db.backupRun.findFirst({ where: { kind: "restore-test", ok: true }, orderBy: { finishedAt: "desc" } });
  add("restore", "launch", "A restore test passed in the last 35 days", r && now.getTime() - r.finishedAt.getTime() < 35 * day ? "done" : "todo", r ? `Last passing restore test: ${r.finishedAt.toISOString()}.` : "Never restore-tested.", ["live"]);

  // Legal
  const legal = await getSetting<{ reviewed: boolean }>(db, KEYS.legal);
  add("legal", "launch", "Policies reviewed by a qualified person", legal?.reviewed ? "done" : "todo", legal?.reviewed ? "You confirmed the shipping, returns, privacy and terms pages were reviewed." : "The policy pages contain placeholder wording marked for counsel. Tick this only after review.", ["live"]);

  return items;
}

export interface Readiness { mode: "none" | Mode; blockers: ChecklistItem[]; ready: boolean }

/** Blocking items for the mode in effect. Items with status "warn" never block a test launch but do block live. */
export function readinessFor(items: ChecklistItem[], mode: "none" | "test" | "live"): Readiness {
  if (mode === "none") return { mode, blockers: items.filter((i) => i.id === "stripe-key"), ready: false };
  const blockers = items.filter((i) => i.requiredFor.includes(mode) && i.status !== "done" && (mode === "live" || i.status === "todo"));
  return { mode, blockers, ready: blockers.length === 0 };
}

export const ACTIVATE_PHRASE = "ACTIVATE";
export const LIVE_PHRASE = "TAKE REAL PAYMENTS";

export interface ActivationInput { ownerAuthorises: boolean; phrase: string; livePhrase?: string }

/**
 * Records the owner's authorisation to launch. Nothing here runs unless the owner submits the wizard form.
 *  - test mode: records the authorisation only. No control is changed: no live payments, no supplier spending.
 *  - live mode: additionally needs a stored live key with its live confirmation, the host flag ALLOW_LIVE_STRIPE=true,
 *    a second typed phrase, and only then sets liveCheckoutEnabled and supplierOrdersEnabled (caps already required).
 */
export async function activateBusiness(db: PrismaClient, input: ActivationInput, env: Record<string, string | undefined> = process.env) {
  if (!input.ownerAuthorises) throw new Error("Tick the box to confirm you authorise the launch");
  if (input.phrase.trim() !== ACTIVATE_PHRASE) throw new Error(`Type ${ACTIVATE_PHRASE} to confirm`);
  const items = await buildChecklist(db, env);
  const mode = await effectiveStripeMode(db, env);
  const ready = readinessFor(items, mode);
  if (!ready.ready) throw new Error(`Not ready: ${ready.blockers.map((b) => b.label).join("; ") || "no Stripe key"}`);
  const stripe = await db.integrationConfig.findUnique({ where: { code: "stripe" } });
  let liveRequested = false;
  if (mode === "live") {
    if (input.livePhrase?.trim() !== LIVE_PHRASE) throw new Error(`Live payments need a second confirmation: type ${LIVE_PHRASE}`);
    if (env.ALLOW_LIVE_STRIPE !== "true") throw new Error("The host flag ALLOW_LIVE_STRIPE=true is not set, so live payments stay off. Set it in the host's environment, then try again.");
    const fromHost = isLiveStripeKey(env.STRIPE_SECRET_KEY) && !stripe?.encryptedCredentials;
    if (!fromHost && !stripe?.liveConfirmedAt) throw new Error("The live key was not saved with the live-payments confirmation");
    liveRequested = true;
  }
  const act = await db.$transaction(async (tx) => {
    const a = await tx.businessActivation.create({ data: { mode, liveRequested, snapshot: items.map((i) => ({ id: i.id, status: i.status })) as object } });
    if (liveRequested) await tx.controlSettings.upsert({ where: { id: "singleton" }, create: { liveCheckoutEnabled: true, supplierOrdersEnabled: true }, update: { liveCheckoutEnabled: true, supplierOrdersEnabled: true } });
    await tx.auditLog.create({ data: { actor: "owner", action: "business.activated", detail: { activationId: a.id, mode, liveEnabled: liveRequested } } });
    return a;
  });
  return { id: act.id, mode, liveEnabled: liveRequested };
}

/** Takes the launch back: live checkout and supplier orders off, authorisation marked revoked. */
export async function revokeActivation(db: PrismaClient) {
  await db.$transaction([
    db.businessActivation.updateMany({ where: { revokedAt: null }, data: { revokedAt: new Date() } }),
    db.controlSettings.upsert({ where: { id: "singleton" }, create: { liveCheckoutEnabled: false, supplierOrdersEnabled: false }, update: { liveCheckoutEnabled: false, supplierOrdersEnabled: false } }),
    db.auditLog.create({ data: { actor: "owner", action: "business.activation.revoked" } }),
  ]);
}

export async function currentActivation(db: PrismaClient) {
  return db.businessActivation.findFirst({ where: { revokedAt: null }, orderBy: { authorisedAt: "desc" } });
}

export { SUPPLIER_DEFINITIONS };
