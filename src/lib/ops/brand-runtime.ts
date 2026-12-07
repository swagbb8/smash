import type { PrismaClient } from "@prisma/client";
import { setRuntimeBrand } from "@/config/brand";
import type { Identity } from "./setup";

let loadedAt = 0;
const TTL_MS = 60_000;

/** Loads the owner's store name and support email from the setup wizard (cached for a minute per server). */
export async function refreshBrand(db: PrismaClient, force = false): Promise<void> {
  if (!force && Date.now() - loadedAt < TTL_MS) return;
  loadedAt = Date.now();
  try {
    const row = await db.setupSetting.findUnique({ where: { key: "identity" } });
    const v = (row?.value ?? null) as Partial<Identity> | null;
    setRuntimeBrand({ name: v?.brandName, supportEmail: v?.supportEmail });
  } catch {
    // Database unavailable: keep the last known (or build-time) branding.
  }
}
