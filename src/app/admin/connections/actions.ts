"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/admin/auth";
import { saveCredentials, testConnection, setEnabled, setAutoSync, runImport } from "@/lib/supplier/connections";

function back(msg: string): never {
  redirect(`/admin/connections?msg=${encodeURIComponent(msg)}`);
}

async function guard(fn: () => Promise<string>) {
  await requireAdmin();
  let msg: string;
  try { msg = await fn(); } catch (e) { msg = `Error: ${(e as Error).message}`; }
  revalidatePath("/admin/connections");
  back(msg);
}

export async function saveCredentialsAction(formData: FormData) {
  return guard(async () => {
    const code = String(formData.get("code"));
    const input: Record<string, string> = {};
    for (const [k, v] of formData.entries()) if (k !== "code" && typeof v === "string") input[k] = v;
    await saveCredentials(db, code, input);
    return `${code}: credentials saved (encrypted). Run a connection test next.`;
  });
}

export async function testConnectionAction(formData: FormData) {
  return guard(async () => {
    const code = String(formData.get("code"));
    const r = await testConnection(db, code);
    return `${code}: ${r.ok ? "CONNECTED" : "test failed"} — ${r.message}`;
  });
}

export async function setEnabledAction(formData: FormData) {
  return guard(async () => {
    const code = String(formData.get("code"));
    await setEnabled(db, code, formData.get("enabled") === "true");
    return `${code}: ${formData.get("enabled") === "true" ? "enabled" : "disabled"}`;
  });
}

export async function setAutoSyncAction(formData: FormData) {
  return guard(async () => {
    const code = String(formData.get("code"));
    await setAutoSync(db, code, Number(formData.get("minutes")));
    return `${code}: automatic sync updated`;
  });
}

export async function importAction(formData: FormData) {
  return guard(async () => {
    const code = String(formData.get("code"));
    const r = await runImport(db, code);
    return `${code} import: scanned ${r.scanned}, published ${r.published}, excluded ${r.excluded}, errors ${r.errors.length}`;
  });
}
