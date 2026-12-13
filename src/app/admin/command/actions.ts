"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/admin/auth";
import { setControls } from "@/lib/runtime";
import { testConnection } from "@/lib/supplier/connections";
import { stripeMode, getStripe } from "@/lib/payments/stripe";
import { checkPassword } from "@/lib/admin/auth";
import { randomUUID } from "node:crypto";
import type { PayoutFrequency } from "@prisma/client";
import { authorizationSnapshot, getPayoutSettings, recordManualDistribution, type StripePayoutApi } from "@/lib/finance/payouts";
import { postEntry, walletTopUpEntry } from "@/lib/finance/ledger";
import { ledgerStripe } from "@/lib/finance/sweep";

/** "12.34" -> 1234 without floating point. Null when it is not a plain amount. */
export async function parseCents(v: FormDataEntryValue | null): Promise<number | null> {
  const m = String(v ?? "").trim().replace(/[$,]/g, "").match(/^(\d{1,7})(?:\.(\d{1,2}))?$/);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}
const back = (msg: string): never => redirect("/admin/command?msg=" + encodeURIComponent(msg) + "#money");

const audit = (action: string, detail: object) => db.auditLog.create({ data: { actor: "owner", action, detail } });

/** Master emergency pause: stops every automated job that spends or changes things (same flag as Settings). */
export async function masterPauseAction(fd: FormData) {
  await requireAdmin();
  const on = fd.get("on") === "1";
  await setControls({ emergencyShutdown: on });
  await audit("controls.killswitch", { emergencyShutdown: on, from: "command" });
  revalidatePath("/admin", "layout");
  redirect("/admin/command");
}

/** Automatic supplier payment from the CJ wallet, and the reserve kept in it. */
export async function supplierPaymentsAction(fd: FormData) {
  await requireAdmin();
  const autoPay = fd.get("autoPay") === "1";
  const reserve = Math.round(Math.min(10_000, Math.max(0, Number(fd.get("reserve") ?? 20))) * 100);
  const target = Math.round(Math.min(100_000, Math.max(0, Number(fd.get("target") ?? 0))) * 100);
  await db.automationSettings.upsert({ where: { id: "singleton" }, update: { autoPaySupplierOrders: autoPay, supplierReserveCents: reserve, walletTargetCents: target }, create: { autoPaySupplierOrders: autoPay, supplierReserveCents: reserve, walletTargetCents: target } });
  await audit("settings.supplier-payments", { autoPaySupplierOrders: autoPay, supplierReserveCents: reserve });
  revalidatePath("/admin/command");
  redirect("/admin/command?msg=" + encodeURIComponent(autoPay ? "Auto-pay is on" : "Auto-pay is off"));
}

/** Tests the database, every enabled supplier and Stripe, read-only. Never shows a key. */
export async function testAllAction() {
  await requireAdmin();
  const results: { name: string; ok: boolean; note: string }[] = [];
  try { await db.$queryRaw`SELECT 1`; results.push({ name: "Database", ok: true, note: "reachable" }); }
  catch (e) { results.push({ name: "Database", ok: false, note: (e as Error).message.slice(0, 120) }); }
  const suppliers = await db.supplier.findMany({ where: { enabled: true, code: { not: "mock" } }, select: { code: true, name: true } });
  for (const s of suppliers) {
    try { const r = await testConnection(db, s.code); results.push({ name: s.name, ok: !!r.ok, note: (r.message || (r.ok ? "connected" : "failed")).slice(0, 120) }); }
    catch (e) { results.push({ name: s.name, ok: false, note: (e as Error).message.slice(0, 120) }); }
  }
  const mode = stripeMode();
  if (mode === "none") results.push({ name: "Stripe", ok: false, note: "no key set" });
  else {
    const controls = await db.controlSettings.findUnique({ where: { id: "singleton" } });
    try { await getStripe({ allowLive: !!controls?.liveCheckoutEnabled }).balance.retrieve(); results.push({ name: `Stripe (${mode})`, ok: true, note: "key works" }); }
    catch (e) { results.push({ name: `Stripe (${mode})`, ok: false, note: (e as Error).message.slice(0, 120) }); }
  }
  await audit("command.test-all", { results });
  redirect("/admin/command?tested=1");
}

/** Payout rules. Needs the admin password; turning automatic payouts on also needs the word AUTHORIZE. */
export async function payoutSettingsAction(fd: FormData) {
  await requireAdmin();
  if (!checkPassword(String(fd.get("password") ?? ""))) back("Wrong password. Nothing changed.");
  const current = await getPayoutSettings(db);
  const enable = fd.get("enabled") === "on";
  if (enable && !current.authorizedAt && String(fd.get("confirm") ?? "").trim().toUpperCase() !== "AUTHORIZE") back("Type AUTHORIZE to turn on automatic payouts.");
  const cents = async (k: string) => (await parseCents(fd.get(k))) ?? null;
  const [min, max, keep, running] = await Promise.all([cents("min"), cents("max"), cents("keep"), cents("running")]);
  if (min === null || max === null || keep === null || running === null || max < min) back("Check the amounts: whole dollars or dollars and cents, and the maximum at least the minimum.");
  const pct = Math.round(Number(fd.get("pct")));
  if (!Number.isInteger(pct) || pct < 0 || pct > 100) back("Share must be 0 to 100%.");
  const freq = String(fd.get("frequency")) as PayoutFrequency;
  if (!["DAILY", "WEEKLY", "MONTHLY"].includes(freq)) back("Pick how often.");
  const goesTo = fd.get("goesTo") === "PERSONAL" ? "PERSONAL" as const : "BUSINESS_BANK" as const;
  const label = (k: string) => { const v = String(fd.get(k) ?? "").trim().slice(0, 60); return /\d{5,}/.test(v) ? null : v || null; }; // labels only, never account numbers
  // Authorizing records which mode, Stripe account and bank it applies to; a later change to any of them stops payouts.
  let snapshot = {};
  if (enable && !current.authorizedAt) {
    const controls = await db.controlSettings.findUnique({ where: { id: "singleton" } });
    const s = ledgerStripe({ liveCheckoutEnabled: !!controls?.liveCheckoutEnabled });
    if (!s) back("Connect Stripe before authorizing payouts.");
    snapshot = await authorizationSnapshot(s!.stripe as unknown as StripePayoutApi, s!.mode).catch(() => null) ?? back("Could not read your Stripe account. Nothing changed.");
  }
  const off = enable ? {} : { authorizedMode: null, authorizedAccountId: null, authorizedDestination: null };
  const data = { frequency: freq, minPayoutCents: min!, maxPayoutCents: max!, minRetainedCents: keep!, monthlyOperatingCents: running!, distributePct: pct, enabled: enable, authorizedAt: enable ? (current.authorizedAt ?? new Date()) : null, stripePayoutGoesTo: goesTo, businessBankLabel: label("businessLabel"), personalAccountLabel: label("personalLabel"), ...snapshot, ...off };
  await db.payoutSettings.update({ where: { id: "singleton" }, data });
  await audit("settings.payouts", { ...data, authorizedAt: data.authorizedAt?.toISOString() ?? null });
  revalidatePath("/admin/command");
  back(enable ? (current.authorizedAt ? "Payout settings saved." : "Automatic payouts authorized.") : "Payout settings saved. Automatic payouts are off.");
}

/** The owner moved money to themselves outside Stripe. Records it in the books only. */
export async function manualDistributionAction(fd: FormData) {
  await requireAdmin();
  if (fd.get("confirm") !== "on") back("Tick the box to confirm the money has actually moved.");
  const amount = await parseCents(fd.get("amount"));
  if (!amount) back("Enter the amount you moved.");
  const controls = await db.controlSettings.findUnique({ where: { id: "singleton" } });
  const mode = ledgerStripe({ liveCheckoutEnabled: !!controls?.liveCheckoutEnabled })?.mode ?? "TEST";
  const kind = fd.get("kind") === "withdrawal" ? "withdrawal" : "distribution";
  await recordManualDistribution(db, mode, amount!, new Date(), kind);
  await audit("owner.distribution", { amountCents: amount, mode, kind });
  revalidatePath("/admin/command");
  back(`Recorded $${(amount! / 100).toFixed(2)} paid to you.`);
}

/** The owner topped up the CJ wallet. Records it in the books (real supplier money is always LIVE). */
export async function walletTopUpAction(fd: FormData) {
  await requireAdmin();
  const amount = await parseCents(fd.get("amount"));
  if (!amount) back("Enter the top-up amount.");
  const from = fd.get("from") === "owner" ? "owner" : "bank";
  await postEntry(db, walletTopUpEntry({ mode: "LIVE", id: randomUUID(), supplierCode: "cj", amountCents: amount!, from, at: new Date() }));
  await audit("wallet.topup", { amountCents: amount, from });
  revalidatePath("/admin/command");
  back(`Recorded a $${(amount! / 100).toFixed(2)} CJ top-up.`);
}

/** How supplier purchases are funded. Funded automatic needs the float amount, the word APPROVE and the admin password. */
export async function fundingModeAction(fd: FormData) {
  await requireAdmin();
  const mode = String(fd.get("mode"));
  if (!["SELF_FUNDING", "FUNDED_AUTOMATIC", "MANUAL"].includes(mode)) back("Pick a mode.");
  if (!checkPassword(String(fd.get("password") ?? ""))) back("Wrong password. Nothing changed.");
  const card = ["BUSINESS_DEBIT", "CREDIT_CARD", "ISSUING"].includes(String(fd.get("card"))) ? String(fd.get("card")) : "BUSINESS_DEBIT";
  let float = {};
  if (mode === "FUNDED_AUTOMATIC") {
    const cents = await parseCents(fd.get("float"));
    if (!cents) back("Enter the operating float: the most business money SMASH may use before payments settle.");
    if (String(fd.get("confirm") ?? "").trim().toUpperCase() !== "APPROVE") back("Type APPROVE to allow the operating float.");
    float = { fundedFloatCents: cents!, fundedFloatApprovedAt: new Date() };
  } else float = { fundedFloatCents: 0, fundedFloatApprovedAt: null };
  await db.automationSettings.upsert({ where: { id: "singleton" }, update: { fundingMode: mode as never, supplierCardSource: card, ...float }, create: { fundingMode: mode as never, supplierCardSource: card, ...float } });
  await audit("settings.funding-mode", { mode, card, ...float });
  revalidatePath("/admin/command");
  back(mode === "MANUAL" ? "Manual mode: every supplier order and payment now waits for you." : mode === "FUNDED_AUTOMATIC" ? "Funded automatic is on, within your float." : "Self-funding is on.");
}

/** One-time: the business bank balance today, so business money already there counts. Booked as the opening balance. */
export async function bankOpeningAction(fd: FormData) {
  await requireAdmin();
  if (!checkPassword(String(fd.get("password") ?? ""))) back("Wrong password. Nothing changed.");
  const cents = await parseCents(fd.get("amount"));
  if (cents === null) back("Enter the business bank balance.");
  if (await db.journalEntry.findFirst({ where: { source: "bank:opening", mode: "LIVE" } })) back("The opening balance is already recorded.");
  if (cents! > 0) await postEntry(db, { mode: "LIVE", source: "bank:opening", externalId: "opening", occurredAt: new Date(), memo: "Business bank opening balance (entered by owner)", lines: [{ account: "bank", debit: cents! }, { account: "owner_contributions", credit: cents! }] });
  await audit("bank.opening", { amountCents: cents });
  revalidatePath("/admin/command");
  back(`Recorded a business bank balance of $${(cents! / 100).toFixed(2)}.`);
}

/** Read-only Mercury token so SMASH can verify the business bank balance. It is stored encrypted and never shown. */
export async function bankConnectAction(fd: FormData) {
  await requireAdmin();
  if (!checkPassword(String(fd.get("password") ?? ""))) back("Wrong password. Nothing changed.");
  const { saveMercuryToken, refreshMercury } = await import("@/lib/finance/bank");
  try { await saveMercuryToken(db, String(fd.get("token") ?? ""), String(fd.get("accountId") ?? "").trim() || undefined); } catch (e) { back((e as Error).message); }
  const cents = await refreshMercury(db);
  await audit("bank.connect", { provider: "mercury", ok: cents !== null });
  revalidatePath("/admin/command");
  back(cents === null ? "Saved, but Mercury did not return a balance. Check the token is read-only and active." : `Bank connected: $${(cents / 100).toFixed(2)} available.`);
}

/** How CJ is paid: SMASH from the wallet, or CJ's own Auto Payment (wallet or bound card) for orders SMASH adds to the cart. */
export async function cjPathAction(fd: FormData) {
  await requireAdmin();
  if (!checkPassword(String(fd.get("password") ?? ""))) back("Wrong password. Nothing changed.");
  const path = fd.get("path") === "CJ_AUTO_PAY" ? "CJ_AUTO_PAY" : "SMASH_WALLET";
  const source = fd.get("source") === "CARD" ? "CARD" : "WALLET";
  await db.automationSettings.upsert({ where: { id: "singleton" }, update: { cjPaymentPath: path, cjAutoPaySource: source }, create: { cjPaymentPath: path, cjAutoPaySource: source } });
  await audit("settings.cj-payment", { path, source });
  revalidatePath("/admin/command");
  back(path === "CJ_AUTO_PAY" ? "CJ Auto Payment path is on. Turn on Auto Payment in My CJ too." : "SMASH pays CJ from the wallet.");
}
