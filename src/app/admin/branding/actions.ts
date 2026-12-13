"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { approveStyle, ingestUpload, MAX_UPLOAD_BYTES } from "@/lib/originals/brand";

const back = (q: string) => redirect(`/admin/branding?${q}`);

export async function approveStyleAction(formData: FormData) {
  await requireAdmin();
  const approve = formData.get("approve") === "1";
  await approveStyle(db, approve);
  await db.auditLog.create({ data: { actor: "owner", action: approve ? "brand.style.approved" : "brand.style.withdrawn", detail: { style: "SMASH" } } }).catch(() => undefined);
  revalidatePath("/admin/branding");
  back(`msg=${approve ? "Style approved. Branded products can now be made from it." : "Approval withdrawn. No new branded products will be made."}`);
}

export async function uploadLogoAction(formData: FormData) {
  await requireAdmin();
  const f = formData.get("logo");
  if (!(f instanceof File) || f.size === 0) back("error=Choose an SVG or PNG file.");
  const file = f as File;
  if (file.size > MAX_UPLOAD_BYTES) back("error=The file is larger than 5 MB.");
  let q = "";
  try {
    const r = await ingestUpload(db, Buffer.from(await file.arrayBuffer()));
    q = `msg=${encodeURIComponent(`Logo saved (${r.saved.join(", ")}). ${r.notes.join(" ")} Approve the style again to use it.`)}`;
  } catch (e) {
    q = `error=${encodeURIComponent((e as Error).message)}`;
  }
  revalidatePath("/admin/branding");
  back(q);
}

export async function originalsAllowanceAction(formData: FormData) {
  await requireAdmin();
  const n = Math.min(50, Math.max(0, Math.floor(Number(formData.get("perDay")) || 0)));
  await db.brandSettings.update({ where: { id: "brand" }, data: { originalsPerDay: n } });
  revalidatePath("/admin/branding");
  back(`msg=New branded products per day: ${n}`);
}

export async function runOriginalsAction() {
  await requireAdmin();
  const { buildAdapterFor } = await import("@/lib/supplier/connections");
  const { runOriginals } = await import("@/lib/originals/pipeline");
  const { PrintifyAdapter } = await import("@/lib/supplier/printify/adapter");
  let q = "";
  try {
    const a = await buildAdapterFor(db, "printify");
    if (!(a instanceof PrintifyAdapter)) throw new Error("Connect Printify first (Admin, Connections).");
    const r = await runOriginals(db, a, { maxSteps: 12 });
    q = r.blocked ? `error=${encodeURIComponent(r.blocked)}` : `msg=${encodeURIComponent(`Planned ${r.planned}, moved ${r.advanced} steps, ${r.imported} now in the store.${r.notes.length ? " " + r.notes.slice(0, 3).join(" | ") : ""}`)}`;
  } catch (e) {
    q = `error=${encodeURIComponent((e as Error).message)}`;
  }
  revalidatePath("/admin/branding");
  back(q);
}
