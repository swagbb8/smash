"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/admin/auth";
import { JOB_NAMES, type JobName } from "@/lib/automation/cycle";
import { acknowledgeAlert, newOwnerId, retryDeadJob, setPaused } from "@/lib/automation/jobs";
import { runManagedJob } from "@/lib/automation/scheduler";
import { setControls } from "@/lib/runtime";
import { approveHeldOrder, mirrorJobSwitch, saveAutomationSettings, SETTINGS_BOUNDS, type NumericSetting } from "@/lib/automation/limits";
import { reenableProduct } from "@/lib/automation/product-hold";
import { clearSuspensionOverride, liftSuspension } from "@/lib/automation/reliability";
import { retrySupplierJob } from "@/lib/automation/supplier-health";
import { redirect } from "next/navigation";

const jobOf = (fd: FormData): JobName => {
  const j = String(fd.get("job") ?? "");
  if (!(JOB_NAMES as string[]).includes(j)) throw new Error("unknown job");
  return j as JobName;
};
const audit = (action: string, detail: object) => db.auditLog.create({ data: { actor: "owner", action, detail } });

export async function runJobNowAction(fd: FormData) {
  await requireAdmin();
  const job = jobOf(fd);
  await audit("automation.run", { job });
  await runManagedJob(job, { owner: newOwnerId("admin"), trigger: "manual", force: true, discoverBudgetMs: 120_000, syncBudgetMs: 120_000 });
  revalidatePath("/admin/automation");
}
export async function pauseJobAction(fd: FormData) {
  await requireAdmin();
  const job = jobOf(fd);
  const paused = fd.get("paused") === "1";
  await setPaused(db, job, paused);
  await mirrorJobSwitch(db, job, !paused); // the Limits job switches show the same state
  await audit(paused ? "automation.pause" : "automation.resume", { job });
  revalidatePath("/admin/automation");
}
export async function retryDeadJobAction(fd: FormData) {
  await requireAdmin();
  const job = jobOf(fd);
  await retryDeadJob(db, job);
  await audit("automation.retry-dead", { job });
  revalidatePath("/admin/automation");
}
export async function ackAlertAction(fd: FormData) {
  await requireAdmin();
  await acknowledgeAlert(db, String(fd.get("id") ?? ""));
  revalidatePath("/admin/automation");
}
/** Kill switch: the same emergency shutdown flag as Settings; stops every job except the read-only watchdog. */
export async function killSwitchAction(fd: FormData) {
  await requireAdmin();
  const on = fd.get("on") === "1";
  await setControls({ emergencyShutdown: on });
  await audit("controls.killswitch", { emergencyShutdown: on });
  revalidatePath("/admin/automation");
}

const back = (msg: string) => redirect(`/admin/automation?msg=${encodeURIComponent(msg)}`);

/** Owner approves an order held by an automation limit. The hard supplier-order gates still apply when it is sent. */
export async function approveOrderAction(fd: FormData) {
  await requireAdmin();
  const orderId = String(fd.get("orderId") ?? "");
  let msg = "Order approved. It will be sent to the supplier on the next fulfil run, if supplier orders are authorised in Settings.";
  try { await approveHeldOrder(db, orderId, "owner"); } catch (e) { msg = `Not approved: ${(e as Error).message}`; }
  revalidatePath("/admin/automation");
  back(msg);
}

export async function reenableProductAction(fd: FormData) {
  await requireAdmin();
  const r = await reenableProduct(db, String(fd.get("productId") ?? ""), "owner");
  revalidatePath("/admin/automation");
  back(r.republished ? "Product is on sale again. The next price check hides it again if it still cannot make the minimum profit." : `Not republished: ${r.reason}`);
}

export async function liftSuspensionAction(fd: FormData) {
  await requireAdmin();
  const r = await liftSuspension(db, String(fd.get("supplierId") ?? ""), String(fd.get("note") ?? "owner override"), "owner");
  revalidatePath("/admin/automation");
  back(`Suspension lifted; ${r.restored} listing(s) restored. It stays active even with a low score until you clear the override.`);
}

export async function clearOverrideAction(fd: FormData) {
  await requireAdmin();
  await clearSuspensionOverride(db, String(fd.get("supplierId") ?? ""), "owner");
  revalidatePath("/admin/automation");
  back("Override cleared. Automatic suspension applies again.");
}

export async function retrySupplierJobAction(fd: FormData) {
  await requireAdmin();
  const job = jobOf(fd);
  const supplier = String(fd.get("supplier") ?? "");
  await retrySupplierJob(db, job, supplier);
  await audit("automation.retry-supplier", { job, supplier });
  revalidatePath("/admin/automation");
}

/** Saves the automation limits and job switches. Money is entered in dollars. Every change is audit-logged. */
export async function saveLimitsAction(fd: FormData) {
  await requireAdmin();
  const num = (k: string) => { const v = String(fd.get(k) ?? "").trim(); return v === "" ? Number.NaN : Number(v); };
  const patch: Partial<Record<NumericSetting, number>> = {
    maxSupplierSpendPerDayCents: Math.round(num("maxSupplierSpendPerDay") * 100),
    maxSpendPerOrderCents: Math.round(num("maxSpendPerOrder") * 100),
    maxOrdersPerHour: Math.round(num("maxOrdersPerHour")),
    maxPriceChangePct: num("maxPriceChangePct"),
    maxNewProductsPerDay: Math.round(num("maxNewProductsPerDay")),
    supplierSuspendBelowScore: Math.round(num("supplierSuspendBelowScore")),
    supplierMinSample: Math.round(num("supplierMinSample")),
    lateShipmentDays: Math.round(num("lateShipmentDays")),
  };
  void SETTINGS_BOUNDS;
  const jobEnabled = Object.fromEntries(JOB_NAMES.map((j) => [j, fd.get(`job_${j}`) === "on"]));
  let msg = "Limits saved.";
  try {
    const r = await saveAutomationSettings(db, { ...patch, jobEnabled }, "owner");
    msg = Object.keys(r.changes).length ? `Limits saved (${Object.keys(r.changes).length} change(s) logged).` : "No changes.";
  } catch (e) {
    msg = `Not saved: ${(e as Error).message}`;
  }
  revalidatePath("/admin/automation");
  back(msg);
}
