"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/admin/auth";
import { resolveError } from "@/lib/ops/errors";

export async function resolveErrorAction(fd: FormData) {
  await requireAdmin();
  await resolveError(db, String(fd.get("id")));
  revalidatePath("/admin/alerts");
}
