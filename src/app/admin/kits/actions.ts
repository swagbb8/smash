"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/admin/auth";
import { rebuildKits } from "@/lib/kits/builder";

export async function toggleKitHiddenAction(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("id") ?? "");
  const kit = await db.kit.findUnique({ where: { id } });
  if (!kit) redirect("/admin/kits?error=Kit+not+found");
  const hiddenByOwner = !kit.hiddenByOwner;
  await db.kit.update({ where: { id }, data: { hiddenByOwner } });
  await db.auditLog.create({ data: { actor: "owner", action: hiddenByOwner ? "kit.hide" : "kit.show", detail: { id, slug: kit.slug } } });
  revalidatePath("/admin/kits");
  revalidatePath("/kits");
  revalidatePath("/");
  redirect(`/admin/kits?msg=${encodeURIComponent(`${kit.title} is ${hiddenByOwner ? "hidden from" : "shown in"} the store`)}`);
}

export async function rebuildKitsAction() {
  await requireAdmin();
  const r = await rebuildKits(db, { force: true });
  const live = (r.kits ?? []).filter((k) => k.published).length;
  await db.auditLog.create({ data: { actor: "owner", action: "kit.rebuild", detail: { live } } });
  revalidatePath("/admin/kits");
  revalidatePath("/kits");
  revalidatePath("/");
  redirect(`/admin/kits?msg=${encodeURIComponent(`Kits rebuilt: ${live} complete`)}`);
}
