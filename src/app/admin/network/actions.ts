"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireAdmin, checkPassword } from "@/lib/admin/auth";
import { supplierNetwork } from "@/lib/supplier/network";

/** Owner approval for real orders, only after ordering and payment were verified on real orders. Needs the admin password. */
export async function approveProductionAction(fd: FormData) {
  await requireAdmin();
  const code = String(fd.get("code") ?? "");
  const back = (msg: string): never => redirect(`/admin/network?msg=${encodeURIComponent(msg)}#${code}`);
  if (!checkPassword(String(fd.get("password") ?? ""))) back("Wrong password. Nothing changed.");
  const entry = (await supplierNetwork(db)).find((e) => e.code === code);
  if (!entry || entry.maturity !== "Payment verified") back("Only a supplier with verified ordering and payment can be approved.");
  await db.supplier.update({ where: { code }, data: { productionApprovedAt: new Date() } });
  await db.auditLog.create({ data: { actor: "owner", action: "supplier.production-approved", detail: { code } } });
  revalidatePath("/admin/network");
  back(`${entry!.name} approved for real orders.`);
}
