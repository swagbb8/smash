"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { headers } from "next/headers";
import { checkPassword, clearAdminCookie, requireAdmin, setAdminCookie } from "@/lib/admin/auth";
import { getActiveAdapters, getControls, setControls } from "@/lib/runtime";
import { importFromSupplier } from "@/lib/automation/import";
import { getPricingPolicy, savePricingPolicy, validatePolicy, type PricingPolicy } from "@/lib/commerce/policy";
import { syncSupplierInventory } from "@/lib/automation/sync";
import { submitOrderToSuppliers, syncTracking } from "@/lib/automation/fulfillment";
import { getStripe, stripeMode } from "@/lib/payments/stripe";
import { issueRefund, RefundError } from "@/lib/payments/refunds";
import { mockCatalog } from "@/lib/supplier/mock/catalog";
import { MockSupplier } from "@/lib/supplier/mock/adapter";
import { clearFailures, countFailure, lockedUntil } from "@/lib/security/throttle";
import { clientIp } from "@/lib/security/request";

// Owner sign-in is limited per client IP (or one shared bucket when no trusted IP header exists).
const adminKey = (ip: string | null) => ip ?? "global";

export async function loginAction(formData: FormData) {
  const key = adminKey(clientIp(await headers()));
  if (await lockedUntil(db, "admin-ip", key)) redirect("/admin/login?error=locked");
  if (!checkPassword(String(formData.get("password") ?? ""))) {
    await countFailure(db, "admin-ip", key);
    redirect("/admin/login?error=1");
  }
  await clearFailures(db, "admin-ip", key);
  await setAdminCookie();
  redirect("/admin");
}

export async function logoutAction() {
  await clearAdminCookie();
  redirect("/admin/login");
}

export async function updateControlsAction(formData: FormData) {
  await requireAdmin();
  const bool = (k: string) => formData.get(k) === "on";
  const num = (k: string) => Math.max(0, Math.round(Number(formData.get(k) ?? 0) * 100));
  const next = {
    liveCheckoutEnabled: bool("liveCheckoutEnabled"),
    supplierOrdersEnabled: bool("supplierOrdersEnabled"),
    emergencyShutdown: bool("emergencyShutdown"),
    dailySupplierSpendCapCents: num("dailyCap"),
    perOrderSupplierCapCents: num("perOrderCap"),
  };
  await setControls(next);
  // Audit the values that were applied, never the raw form (which could carry arbitrary keys).
  await db.auditLog.create({ data: { actor: "owner", action: "controls.update", detail: next } });
  revalidatePath("/admin/settings");
}

/** Saves the pricing policy. Rates are entered as percentages and money as dollars; nothing is saved unless every field is valid. */
export async function updatePricingPolicyAction(formData: FormData) {
  await requireAdmin();
  const num = (k: string) => {
    const v = String(formData.get(k) ?? "").trim();
    return v === "" ? Number.NaN : Number(v);
  };
  const pct = (k: string) => num(k) / 100;
  const dollars = (k: string) => Math.round(num(k) * 100);
  const policy: PricingPolicy = {
    targetMarginRate: pct("targetMarginPct"),
    paymentFeeRate: pct("paymentFeePct"),
    paymentFeeFixedCents: Math.round(num("paymentFeeFixedCents")),
    overheadRate: pct("overheadPct"),
    advertisingRate: pct("advertisingPct"),
    refundAllowanceRate: pct("refundAllowancePct"),
    minProfitCents: dollars("minProfitDollars"),
    maxDeliveryDays: Math.round(num("maxDeliveryDays")),
    freeShippingThresholdCents: dollars("freeShippingDollars"),
    priceChangeToleranceCents: dollars("priceChangeToleranceDollars"),
  };
  const errors = validatePolicy(policy);
  if (errors.length > 0) redirect(`/admin/settings?msg=${encodeURIComponent(errors.join("; "))}`);
  const before = await getPricingPolicy(db);
  await savePricingPolicy(db, policy);
  await db.auditLog.create({ data: { actor: "owner", action: "pricing.policy.update", detail: { before: { ...before }, after: { ...policy } } } });
  revalidatePath("/admin/settings");
  redirect(`/admin/settings?msg=${encodeURIComponent("Pricing policy saved. Prices follow it at the next reprice run, within 60 minutes.")}`);
}

export async function toggleProductAction(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("productId"));
  const p = await db.product.findUniqueOrThrow({ where: { id } });
  if (!p.published && p.complianceStatus !== "CLEARED") {
    // Compliance holds cannot be bypassed by the publish button; clear the case in Compliance first.
    redirect(`/admin/compliance?msg=${encodeURIComponent(`"${p.title}" is ${p.complianceStatus.toLowerCase()} by compliance and cannot be published`)}`);
  }
  await db.product.update({ where: { id }, data: { published: !p.published } });
  await db.variant.updateMany({ where: { productId: id }, data: { available: !p.published } });
  await db.auditLog.create({ data: { actor: "owner", action: "product.toggle", detail: { id, published: !p.published } } });
  revalidatePath("/admin/products");
}

/** Owner-run automation. Each supplier is isolated; errors are reported, not thrown. */
export async function runSupplierAction(formData: FormData) {
  await requireAdmin();
  const code = String(formData.get("code"));
  const adapters = await getActiveAdapters();
  const adapter = adapters.get(code);
  if (!adapter) redirect(`/admin/suppliers?msg=${encodeURIComponent(`${code}: not configured or disabled`)}`);
  const op = String(formData.get("op"));
  let msg = "";
  if (op === "import") {
    const r = await importFromSupplier(db, adapter, { keywords: ["", "clothing", "electronics", "pet", "home", "tools", "beauty", "kitchen", "car"], pagesPerKeyword: 2, pageSize: 50 });
    msg = `import ${code}: scanned ${r.scanned}, published ${r.published}, excluded ${r.excluded}, merged ${r.merged}, errors ${r.errors.length}`;
  } else if (op === "sync") {
    const r = await syncSupplierInventory(db, adapter);
    msg = `sync ${code}: checked ${r.checked}, unpublished ${r.unpublished}, errors ${r.errors.length}`;
  } else if (op === "tracking") {
    const r = await syncTracking(db, adapters);
    msg = `tracking: checked ${r.checked}, updated ${r.updated}, errors ${r.errors.length}`;
  }
  revalidatePath("/admin");
  redirect(`/admin/suppliers?msg=${encodeURIComponent(msg)}`);
}

/** Loads the sandbox catalogue. Clearly mock; never presented as a real supplier. */
export async function loadMockCatalogAction(formData: FormData) {
  await requireAdmin();
  if (stripeMode() === "live") throw new Error("refusing to load mock data while live mode is configured");
  const n = Math.min(5000, Math.max(10, Number(formData.get("count") ?? 200)));
  const adapter = new MockSupplier(mockCatalog(n));
  const r = await importFromSupplier(db, adapter, { keywords: [""], pagesPerKeyword: Math.ceil(n / 50), pageSize: 50 });
  redirect(`/admin/suppliers?msg=${encodeURIComponent(`mock catalogue: scanned ${r.scanned}, published ${r.published}`)}`);
}

export async function submitOrderAction(formData: FormData) {
  await requireAdmin();
  const orderId = String(formData.get("orderId"));
  const [controls, adapters] = await Promise.all([getControls(), getActiveAdapters()]);
  // Owner-initiated: bypasses backoff and clears a flag on a failed supplier row.
  const results = await submitOrderToSuppliers(db, orderId, adapters, controls, { manual: true });
  revalidatePath("/admin/orders");
  const summary = results.map((r) => `${r.supplierCode}:${r.outcome}${r.reason ? ` (${r.reason})` : ""}`).join(", ");
  redirect(`/admin/orders?msg=${encodeURIComponent(summary)}`);
}

/**
 * Partial or full refund, owner-initiated. Refused for live keys, unshipped orders, missing payment
 * intents, and any amount that would take the total refunded above what the customer paid.
 * Outcome is shown on the refunds page; the order status follows Stripe's answer.
 */
export async function refundAction(formData: FormData) {
  await requireAdmin();
  const orderId = String(formData.get("orderId"));
  const amountCents = Math.round(Number(formData.get("amount")) * 100);
  const reason = String(formData.get("reason") ?? "").slice(0, 200);
  let msg: string;
  try {
    const r = await issueRefund(db, { orderId, amountCents, reason, mode: stripeMode(), gateway: () => getStripe() });
    msg = `refund recorded; order is now ${r.orderStatus.replace(/_/g, " ").toLowerCase()}, $${(r.remainingCents / 100).toFixed(2)} still refundable`;
  } catch (e) {
    if (!(e instanceof RefundError)) throw e;
    msg = e.message;
  }
  revalidatePath("/admin/refunds");
  redirect(`/admin/refunds?msg=${encodeURIComponent(msg)}`);
}
