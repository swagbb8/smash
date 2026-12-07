import type { PrismaClient } from "@prisma/client";
import { db } from "./db";
import { buildAdapterFor } from "./supplier/connections";
import type { SupplierAdapter } from "./supplier/types";
import type { ControlState } from "./commerce/controls";

export async function getControls(client: PrismaClient = db): Promise<ControlState & { updatedAt: Date }> {
  // Read first: this runs on every checkout and job, and a plain read takes no row lock. On first use the row is
  // created with ON CONFLICT DO NOTHING, so concurrent first requests cannot fail with a unique violation.
  const found = await client.controlSettings.findUnique({ where: { id: "singleton" } });
  if (found) return found;
  await client.controlSettings.createMany({ data: [{ id: "singleton" }], skipDuplicates: true });
  return client.controlSettings.findUniqueOrThrow({ where: { id: "singleton" } });
}

export async function setControls(patch: Partial<ControlState>, client: PrismaClient = db) {
  return client.controlSettings.update({ where: { id: "singleton" }, data: patch });
}

/**
 * Active adapters come from the database: a supplier is active only if the owner enabled it AND its
 * last connection test succeeded (sandbox is always testable). Env-var keys are no longer used.
 * A failing supplier is skipped without affecting the others.
 */
export async function getActiveAdapters(client: PrismaClient = db): Promise<Map<string, SupplierAdapter>> {
  const out = new Map<string, SupplierAdapter>();
  const rows = await client.supplier.findMany({ where: { enabled: true } });
  for (const row of rows) {
    if (row.kind !== "MOCK" && row.connectionStatus !== "CONNECTED") continue;
    try {
      const adapter = await buildAdapterFor(client, row.code);
      if (adapter) out.set(row.code, adapter);
    } catch (e) {
      console.error(`supplier ${row.code} failed to initialise:`, (e as Error).message);
    }
  }
  return out;
}
