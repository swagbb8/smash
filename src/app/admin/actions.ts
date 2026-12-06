"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { headers } from "next/headers";
import { checkPassword, clearAdminCookie, requireAdmin, setAdminCookie } from "@/lib/admin/auth";
import { getActiveAdapters, getControls, setControls } from "@/lib/runtime";
import { importFromSupplier } from "@/lib/automation/import";
import { syncSupplierInventory } from "@/lib/automation/sync";
import { submitOrderToSuppliers, syncTracking } from "@/lib/automation/fulfillment";
import { getStripe, stripeMode } from "@/lib/payments/stripe";
import { refundAmountProblem, releaseRefund, reserveRefund } from "@/lib/payments/refunds";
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

export async function toggleProductAction(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("productId"));
  const p = await db.product.findUniqueOrThrow({ where: { id } });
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
  const results = await submitOrderToSuppliers(db, orderId, adapters, controls);
  revalidatePath("/admin/orders");
  const summary = results.map((r) => `${r.supplierCode}:${r.outcome}${r.reason ? ` (${r.reason})` : ""}`).join(", ");
  redirect(`/admin/orders?msg=${encodeURIComponent(summary)}`);
}

/**
 * Issues a refund. Test mode calls Stripe's refund API; the order and refund rows are only
 * updated after Stripe accepts the refund.
 */
export async function refundAction(formData: FormData) {
  await requireAdmin();
  const orderId = String(formData.get("orderId"));
  const amount = Math.round(Number(formData.get("amount")) * 100);
  const reason = String(formData.get("reason") ?? "").slice(0, 200);
  const problem = refundAmountProblem(amount);
  if (problem) throw new Error(problem);
  const order = await db.order.findUniqueOrThrow({ where: { id: orderId } });
  if (!order.stripePaymentIntent) throw new Error("order has no payment intent to refund");
  // A live key moves real money, so it is used only after the owner has authorised live payments.
  const controls = await getControls();
  const stripe = getStripe({ allowLive: controls.liveCheckoutEnabled });
  // Reserve first (conditional on the amount still being refundable), so concurrent refunds cannot overshoot.
  const reserved = await reserveRefund(db, orderId, amount);
  if (!reserved) throw new Error("invalid refund amount");
  let r: { id: string };
  try {
    r = await stripe.refunds.create({ payment_intent: order.stripePaymentIntent, amount, reason: "requested_by_customer" });
  } catch (e) {
    await releaseRefund(db, orderId, amount);
    throw e;
  }
  await db.$transaction([
    db.refund.create({ data: { orderId, amountCents: amount, stripeRefundId: r.id, reason } }),
    db.order.update({ where: { id: orderId }, data: { status: reserved.refundedCents >= reserved.totalCents ? "REFUNDED" : order.status } }),
    db.orderEvent.create({ data: { orderId, type: "REFUND", message: `refunded ${amount} cents: ${reason}` } }),
  ]);
  revalidatePath("/admin/refunds");
  redirect("/admin/refunds");
}
