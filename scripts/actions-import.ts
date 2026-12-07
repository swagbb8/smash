// Daily catalogue import, run by GitHub Actions (.github/workflows/import.yml) so it keeps going without Claude
// or the owner's computer. Uses the same import pipeline as the store: compliance gate, profit and delivery rules,
// duplicate merging, the owner's daily new-product limit, and resumable cursors (a stopped run continues next time).
//
// Needs: DATABASE_URL (direct Postgres URL), plus either the supplier keys as environment variables (CJ_API_KEY)
// or SECRETS_KEY, which unlocks the keys already saved in the store's Connections page.
// IMPORT_BUDGET_MIN limits the run time (default 150 minutes: CJ's daily API allowance runs out before that, and a shorter run keeps the free database within its monthly compute hours).
import { PrismaClient } from "@prisma/client";
import { buildSupplier } from "../src/lib/supplier/registry";
import { importFromSupplier } from "../src/lib/automation/import";
import { syncSupplierInventory } from "../src/lib/automation/sync";
import { DISCOVERY_KEYWORDS } from "../src/lib/automation/discovery-keywords";
import { applyStoredIntegrations } from "../src/lib/ops/stored-config";

async function main() {
  const db = new PrismaClient();
  const budgetMs = Number(process.env.IMPORT_BUDGET_MIN ?? 150) * 60_000;
  const started = Date.now();
  const deadline = started + budgetMs;
  if (process.env.SECRETS_KEY) {
    const applied = await applyStoredIntegrations(db).catch((e: Error) => { console.log("stored keys not loaded:", e.message); return []; });
    console.log(`stored connections loaded: ${applied.length}`);
  }
  const codes = (process.env.IMPORT_SUPPLIERS ?? "cj").split(",").map((s) => s.trim()).filter(Boolean);

  for (const code of codes) {
    const adapter = buildSupplier(code);
    if (!adapter) { console.log(`${code}: no key configured, skipped`); continue; }
    const row = await db.supplier.findUnique({ where: { code } });
    if (!row?.enabled) { console.log(`${code}: not enabled in the store's Connections page, skipped`); continue; }
    // Keep about a tenth of the time for the stock and price refresh of products already listed.
    const importDeadline = started + Math.floor(budgetMs * 0.9);
    const r = await importFromSupplier(db, adapter, { keywords: DISCOVERY_KEYWORDS, pageSize: 50, deadline: importDeadline, resume: true });
    console.log(JSON.stringify({ supplier: code, scanned: r.scanned, published: r.published, excluded: r.excluded, held: r.held, merged: r.merged, errors: r.errors.length, firstError: r.errors[0]?.message?.slice(0, 200) }));
    const s = await syncSupplierInventory(db, adapter, undefined, { deadline }).catch((e: Error) => ({ error: e.message }));
    console.log(JSON.stringify({ supplier: code, sync: s }));
  }
  const total = await db.product.count({ where: { published: true } });
  console.log(`published products in the store: ${total}`);
  await db.$disconnect();
}

void main().catch((e) => { console.error("import failed:", (e as Error).message); process.exit(1); });
