// Runs one automation cycle locally (same steps as the cron endpoint, but direct DB access).
// Usage: npx tsx scripts/automation.ts
import { db } from "../src/lib/db";
import { getActiveAdapters, getControls } from "../src/lib/runtime";
import { syncSupplierInventory } from "../src/lib/automation/sync";
import { syncTracking } from "../src/lib/automation/fulfillment";

async function main() {
  const controls = await getControls();
  if (controls.emergencyShutdown) { console.log("emergency shutdown active; nothing run"); return; }
  const adapters = await getActiveAdapters();
  console.log("active suppliers:", [...adapters.keys()]);
  for (const a of adapters.values()) console.log("sync", a.code, await syncSupplierInventory(db, a));
  console.log("tracking", await syncTracking(db, adapters));
}
main().finally(() => db.$disconnect());
