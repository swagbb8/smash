"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/admin/auth";
import { setControls } from "@/lib/runtime";
import { testConnection } from "@/lib/supplier/connections";
import { stripeMode, getStripe } from "@/lib/payments/stripe";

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
  await db.automationSettings.upsert({ where: { id: "singleton" }, update: { autoPaySupplierOrders: autoPay, supplierReserveCents: reserve }, create: { autoPaySupplierOrders: autoPay, supplierReserveCents: reserve } });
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
