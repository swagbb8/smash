"use server";
import { refreshStoredIntegrations } from "@/lib/ops/stored-config";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/admin/auth";
import { getActiveAdapters } from "@/lib/runtime";
import { getStripe, stripeMode } from "@/lib/payments/stripe";
import { saveCheckoutSettings, parseTierText, TAX_MODES, SHIPPING_STRATEGIES, type CheckoutSettingsValue } from "@/lib/checkout/settings";
import { isUsState } from "@/lib/checkout/states";
import { saveSupportPolicy, getSupportPolicy } from "@/lib/support/policy";
import { approveReturn, denyReturn, markReturnReceived, refundReturn, sendReplacement } from "@/lib/returns/rma";
import { createCancellationRequest, denyCancellation, processCancellation } from "@/lib/returns/cancellation";
import { openClaim, recordRecovery, setClaimStatus, type ClaimStatus } from "@/lib/returns/claims";
import { addNote, assignTicket, replyToTicket, setTicketStatus } from "@/lib/support/tickets";

const str = (f: FormData, k: string) => String(f.get(k) ?? "");
const cents = (f: FormData, k: string) => Math.round(Number(str(f, k) || "0") * 100);
const back = (path: string, msg: string): never => redirect(`${path}?msg=${encodeURIComponent(msg)}`);
const stripeDeps = () => ({ mode: stripeMode(), gateway: () => getStripe({ allowLive: process.env.ALLOW_LIVE_STRIPE === "true" }) as never });
const audit = (action: string, detail: object) => db.auditLog.create({ data: { actor: "owner", action, detail } }).catch(() => {});

// ---------- shipping and tax ----------

export async function saveCheckoutSettingsAction(formData: FormData) {
  await requireAdmin();
  const tiers = parseTierText(str(formData, "weightTiers"));
  if (!tiers.ok) back("/admin/shipping-tax", tiers.error);
  const taxMode = str(formData, "taxMode");
  const strategy = str(formData, "shippingStrategy");
  const next: CheckoutSettingsValue = {
    taxMode: (TAX_MODES as readonly string[]).includes(taxMode) ? (taxMode as CheckoutSettingsValue["taxMode"]) : "OFF",
    taxShipping: formData.get("taxShipping") === "on",
    defaultTaxCode: str(formData, "defaultTaxCode").trim() || null,
    shippingStrategy: (SHIPPING_STRATEGIES as readonly string[]).includes(strategy) ? (strategy as CheckoutSettingsValue["shippingStrategy"]) : "HIGHER_OF",
    flatShippingCents: cents(formData, "flatShipping"),
    handlingCents: cents(formData, "handling"),
    freightMarkupBps: Math.round(Number(str(formData, "freightMarkupPct") || "0") * 100),
    weightTiers: tiers.ok ? tiers.tiers : [],
  };
  try {
    await saveCheckoutSettings(db, next);
  } catch (e) {
    back("/admin/shipping-tax", (e as Error).message);
  }
  await audit("checkout.settings.update", { ...next });
  revalidatePath("/admin/shipping-tax");
  back("/admin/shipping-tax", "Shipping and tax settings saved.");
}

export async function saveTaxRateAction(formData: FormData) {
  await requireAdmin();
  const state = str(formData, "state").trim().toUpperCase();
  const pct = Number(str(formData, "ratePct"));
  if (!isUsState(state)) back("/admin/shipping-tax", "Choose a state.");
  if (!Number.isFinite(pct) || pct < 0 || pct > 20) back("/admin/shipping-tax", "Rate must be from 0% to 20%.");
  const rateBps = Math.round(pct * 100);
  const data = { rateBps, registered: formData.get("registered") === "on", label: str(formData, "label").slice(0, 60) };
  await db.taxRate.upsert({ where: { jurisdiction: `US-${state}` }, update: data, create: { jurisdiction: `US-${state}`, ...data } });
  await audit("tax.rate.save", { state, ...data });
  back("/admin/shipping-tax", `Saved ${state} at ${(rateBps / 100).toFixed(2)}%.`);
}

export async function deleteTaxRateAction(formData: FormData) {
  await requireAdmin();
  await db.taxRate.deleteMany({ where: { id: str(formData, "id") } });
  back("/admin/shipping-tax", "Rate removed.");
}

// ---------- policy, cancellations, returns ----------

export async function saveSupportPolicyAction(formData: FormData) {
  await requireAdmin();
  const before = await getSupportPolicy(db);
  const next = {
    returnWindowDays: Math.round(Number(str(formData, "returnWindowDays"))),
    restockingFeeBps: Math.round(Number(str(formData, "restockingFeePct") || "0") * 100),
    waiveRestockingWhenOurFault: formData.get("waive") === "on",
    returnShippingPaidBy: str(formData, "returnShippingPaidBy") === "STORE" ? ("STORE" as const) : ("CUSTOMER" as const),
    returnAddress: str(formData, "returnAddress"),
    returnInstructions: str(formData, "returnInstructions"),
    autoCancelBeforeShipment: formData.get("autoCancel") === "on",
    allowPreShipPartialRefund: formData.get("preShipPartial") === "on",
    autoRefundOnSupplierCancel: formData.get("autoSupplierRefund") === "on",
  };
  try { await saveSupportPolicy(db, next); } catch (e) { back("/admin/returns", (e as Error).message); }
  await audit("support.policy.update", { before, after: next });
  back("/admin/returns", "Returns and cancellation policy saved.");
}

export async function returnStepAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "id");
  const step = str(formData, "step");
  let ok = false;
  let msg = "";
  if (step === "approve") {
    const fee = str(formData, "feeOverride").trim();
    ok = await approveReturn(db, id, { note: str(formData, "note"), feeOverrideCents: fee === "" ? null : Math.round(Number(fee) * 100) });
  } else if (step === "deny") {
    ok = await denyReturn(db, id, str(formData, "reason") || "Not eligible for return");
  } else if (step === "received") {
    ok = await markReturnReceived(db, id, str(formData, "condition") || "Received");
  } else if (step === "refund") {
    await refreshStoredIntegrations();
    const r = await refundReturn(db, id, stripeDeps());
    ok = r.ok;
    msg = r.ok ? `Refunded $${(r.refundCents / 100).toFixed(2)}.` : r.error;
  } else if (step === "replace") {
    ok = await sendReplacement(db, id, str(formData, "note") || "Replacement approved");
    msg = ok ? "Replacement approved. Place the supplier order by hand; nothing was purchased automatically." : "";
  }
  await audit(`return.${step}`, { id, ok });
  revalidatePath("/admin/returns");
  back("/admin/returns", msg || (ok ? "Done." : "That step is not available for this return."));
}

export async function cancellationStepAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "id");
  const step = str(formData, "step");
  let msg = "";
  if (step === "deny") msg = (await denyCancellation(db, id, str(formData, "reason") || "Cancellation not possible")) ? "Denied." : "Not available.";
  else {
    await refreshStoredIntegrations();
    const r = await processCancellation(db, id, { adapters: await getActiveAdapters(), ...stripeDeps() }, { supplierConfirmed: step === "confirm" });
    msg = `${r.status.toLowerCase().replace("_", " ")}${r.note ? `: ${r.note}` : ""}`;
  }
  await audit(`cancellation.${step}`, { id });
  back("/admin/returns", msg);
}

export async function ownerCancelAction(formData: FormData) {
  await requireAdmin();
  const r = await createCancellationRequest(db, str(formData, "orderId"), { source: "OWNER", reason: str(formData, "reason") });
  if (!r.ok) back("/admin/returns", r.error);
  else {
    await refreshStoredIntegrations();
    const p = await processCancellation(db, r.id, { adapters: await getActiveAdapters(), ...stripeDeps() });
    back("/admin/returns", `${p.status.toLowerCase().replace("_", " ")}${p.note ? `: ${p.note}` : ""}`);
  }
}

// ---------- supplier claims ----------

export async function openClaimAction(formData: FormData) {
  await requireAdmin();
  const orderNumber = str(formData, "orderNumber").trim().toUpperCase();
  const order = orderNumber ? await db.order.findUnique({ where: { number: orderNumber }, select: { id: true } }) : null;
  if (orderNumber && !order) back("/admin/claims", "No order with that number.");
  const r = await openClaim(db, { supplierId: str(formData, "supplierId"), orderId: order?.id, type: str(formData, "type"), claimedCents: cents(formData, "amount"), note: str(formData, "note"), externalRef: str(formData, "externalRef") });
  await audit("claim.open", { ok: r.ok });
  back("/admin/claims", r.ok ? "Claim opened." : r.error);
}

export async function claimStepAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "id");
  const step = str(formData, "step");
  let msg: string;
  if (step === "recover") {
    const r = await recordRecovery(db, id, cents(formData, "amount"), str(formData, "reference") || undefined);
    msg = r.ok ? (r.duplicate ? "That payment was already recorded." : "Recovery recorded.") : r.error;
  } else {
    const r = await setClaimStatus(db, id, step as ClaimStatus, str(formData, "note") || undefined);
    msg = r.ok ? "Updated." : r.error;
  }
  await audit(`claim.${step}`, { id });
  back("/admin/claims", msg);
}

// ---------- support inbox ----------

export async function ticketStepAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "id");
  const step = str(formData, "step");
  let msg = "Done.";
  if (step === "reply") {
    const r = await replyToTicket(db, id, str(formData, "body"));
    msg = r.ok ? (r.delivery === "QUEUED" ? "Reply recorded and queued for email." : "Reply recorded. Email is not connected yet, so it was not sent.") : r.error;
  } else if (step === "note") await addNote(db, id, str(formData, "body"));
  else if (step === "status") await setTicketStatus(db, id, str(formData, "status"));
  else if (step === "assign") await assignTicket(db, id, str(formData, "assignee"));
  revalidatePath("/admin/support");
  back("/admin/support", msg);
}
