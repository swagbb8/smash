"use server";

import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/admin/auth";
import { saveCredentials } from "@/lib/supplier/connections";
import { mappingFromForm } from "@/lib/supplier/feed/mapping";

export async function saveMappingAction(formData: FormData) {
  await requireAdmin();
  const code = String(formData.get("code"));
  let msg: string;
  try {
    const f: Record<string, string> = {};
    for (const [k, v] of formData.entries()) if (typeof v === "string") f[k] = v;
    const mapping = mappingFromForm(f);
    await saveCredentials(db, code, { feedMapping: JSON.stringify(mapping) });
    msg = "Mapping saved. Run Test connection on the connection center.";
  } catch (e) {
    msg = `Error: ${(e as Error).message}`;
  }
  redirect(`/admin/connections/mapping/${code}?msg=${encodeURIComponent(msg)}`);
}
