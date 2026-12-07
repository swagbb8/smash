"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/admin/auth";
import { setControls } from "@/lib/runtime";
import { saveCredentials, testConnection, setEnabled } from "@/lib/supplier/connections";
import { saveIntegration, testIntegration, type IntegrationCode } from "@/lib/ops/integrations";
import { applyStoredIntegrations } from "@/lib/ops/stored-config";
import { activateBusiness, revokeActivation, saveIdentity, saveShipping, saveTax, setLegalReviewed } from "@/lib/ops/setup";
import { captureError } from "@/lib/ops/errors";

function formObject(fd: FormData, skip: string[] = []) {
  const o: Record<string, string> = {};
  for (const [k, v] of fd.entries()) if (typeof v === "string" && !k.startsWith("$ACTION") && !skip.includes(k)) o[k] = v;
  return o;
}

/** Runs the work, then redirects back to the step with a one-line result. Error text never contains submitted values. */
async function run(step: string, fn: () => Promise<string>): Promise<never> {
  await requireAdmin();
  let msg: string;
  let ok = true;
  try { msg = await fn(); } catch (e) {
    ok = false;
    msg = (e as Error).message;
    if (!/^(Not ready|Tick|Type|A |An |Live|The |This |That |Choose|List|Enter|Legal|Store|Provider|Save|Paste|support|Stripe|No )/.test(msg)) await captureError(e, { source: "web", action: `setup.${step}` });
  }
  revalidatePath("/admin/setup");
  redirect(`/admin/setup?step=${step}&${ok ? "ok" : "err"}=${encodeURIComponent(msg)}`);
}

export async function saveIdentityAction(fd: FormData) {
  return run("identity", async () => { await saveIdentity(db, formObject(fd)); return "Store identity saved."; });
}

export async function saveSupplierAction(fd: FormData) {
  return run("suppliers", async () => {
    const code = String(fd.get("code"));
    await saveCredentials(db, code, formObject(fd, ["code"]));
    return `${code}: credentials saved (encrypted, not shown again). Now press Test connection.`;
  });
}
export async function testSupplierAction(fd: FormData) {
  return run("suppliers", async () => {
    const code = String(fd.get("code"));
    const r = await testConnection(db, code);
    return `${code}: ${r.ok ? "connection test PASSED" : "connection test FAILED"}. ${r.message}`;
  });
}
export async function enableSupplierAction(fd: FormData) {
  return run("suppliers", async () => {
    const code = String(fd.get("code"));
    await setEnabled(db, code, fd.get("enabled") === "true");
    return `${code}: ${fd.get("enabled") === "true" ? "enabled" : "disabled"}.`;
  });
}

export async function saveStripeAction(fd: FormData) {
  return run("stripe", async () => {
    await saveIntegration(db, "stripe", formObject(fd, ["confirmLive"]), { confirmLive: fd.get("confirmLive") === "on" });
    await applyStoredIntegrations();
    return "Stripe details saved (encrypted, not shown again). Now press Test key.";
  });
}
export async function saveEmailAction(fd: FormData) {
  return run("email", async () => {
    await saveIntegration(db, "email", formObject(fd));
    await applyStoredIntegrations();
    return "Email provider saved (encrypted, not shown again). Now press Test.";
  });
}
export async function testIntegrationAction(fd: FormData) {
  const code = String(fd.get("code")) as IntegrationCode;
  return run(code, async () => {
    const r = await testIntegration(db, code);
    return `${r.ok ? "PASSED" : "FAILED"}: ${r.message}`;
  });
}

export async function saveTaxAction(fd: FormData) {
  return run("tax", async () => {
    await saveTax(db, formObject(fd));
    await saveShipping(db, { mode: fd.get("shippingMode") as never, flatDollars: String(fd.get("flatDollars") ?? ""), freeOverDollars: String(fd.get("freeOverDollars") ?? "") });
    return "Tax and shipping decisions recorded.";
  });
}

export async function saveLimitsAction(fd: FormData) {
  return run("limits", async () => {
    const cents = (k: string) => { const n = Number(fd.get(k)); if (!Number.isFinite(n) || n < 0) throw new Error("Enter amounts of $0 or more"); return Math.round(n * 100); };
    const next = { perOrderSupplierCapCents: cents("perOrderCap"), dailySupplierSpendCapCents: cents("dailyCap") };
    await setControls(next);
    await db.auditLog.create({ data: { actor: "owner", action: "controls.update", detail: next } });
    return "Spend caps saved. These do not enable supplier orders; that stays off until you launch.";
  });
}

export async function legalAction(fd: FormData) {
  return run("launch", async () => { await setLegalReviewed(db, fd.get("reviewed") === "on"); return "Saved."; });
}

export async function activateAction(fd: FormData) {
  return run("launch", async () => {
    const r = await activateBusiness(db, { ownerAuthorises: fd.get("authorise") === "on", phrase: String(fd.get("phrase") ?? ""), livePhrase: String(fd.get("livePhrase") ?? "") });
    return r.liveEnabled ? "Business activated in LIVE mode. Live checkout and supplier orders are now on." : "Authorisation recorded in TEST mode. No live payments and no supplier spending were enabled.";
  });
}
export async function revokeAction() {
  return run("launch", async () => { await revokeActivation(db); return "Activation revoked. Live checkout and supplier orders are off."; });
}
