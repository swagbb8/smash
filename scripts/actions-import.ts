// Daily catalogue import, run by GitHub Actions (.github/workflows/import.yml) so it keeps going without Claude
// or the owner's computer. Uses the same import pipeline as the store: compliance gate, profit and delivery rules,
// duplicate merging, the owner's daily new-product limit, and resumable cursors (a stopped run continues next time).
//
// Suppliers: every supplier that is enabled and passed its connection test in the store's Connections page.
// Needs DATABASE_URL (direct Postgres URL) plus SECRETS_KEY, which unlocks the keys saved in the Connections page.
// Without SECRETS_KEY, only suppliers whose keys are given as environment variables (CJ_API_KEY) can run.
// IMPORT_SUPPLIERS (comma list) narrows the run. IMPORT_BUDGET_MIN limits it (default 150 minutes: CJ's daily API
// allowance runs out before that, and a shorter run keeps the free database within its monthly compute hours).
import { PrismaClient } from "@prisma/client";
import { buildSupplier } from "../src/lib/supplier/registry";
import { buildAdapterFor } from "../src/lib/supplier/connections";
import { importFromSupplier } from "../src/lib/automation/import";
import { DISCOVERY_KEYWORDS } from "../src/lib/automation/discovery-keywords";
import { CJ_CATEGORY_KEYWORDS } from "../src/lib/automation/cj-categories";
import { oldestFirst } from "../src/lib/automation/keyword-order";
import { applyStoredIntegrations } from "../src/lib/ops/stored-config";
import type { SupplierAdapter } from "../src/lib/supplier/types";

async function adapterFor(db: PrismaClient, code: string): Promise<SupplierAdapter | null> {
  if (process.env.SECRETS_KEY) {
    try {
      const a = await buildAdapterFor(db, code);
      if (a) return a;
    } catch (e) {
      console.log(`${code}: saved keys could not be used: ${(e as Error).message.slice(0, 200)}`);
    }
  }
  return buildSupplier(code);
}

// NEON_WS=1 connects over Neon's websocket instead of TCP (for networks where port 5432 is closed, such as the
// workspace that runs this as a fallback when the GitHub run cannot); everything else is identical.
async function client(): Promise<PrismaClient> {
  if (process.env.NEON_WS !== "1") return new PrismaClient();
  const shared = (globalThis as { prisma?: PrismaClient }).prisma; // set by scripts/lib/neon-ws-preload.cjs
  if (shared) return shared;
  const { PrismaNeon } = await import("@prisma/adapter-neon");
  const { neonConfig } = await import("@neondatabase/serverless");
  neonConfig.webSocketConstructor = (await import("ws")).default;
  return new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL! }) });
}

async function main() {
  const db = await client();
  const budgetMs = Number(process.env.IMPORT_BUDGET_MIN ?? 150) * 60_000;
  const deadline = Date.now() + budgetMs;
  const importDeadline = Date.now() + budgetMs * 0.75; // the last quarter is kept for stock/price sync and recalls
  if (process.env.SECRETS_KEY) {
    const applied = await applyStoredIntegrations(db).catch((e: Error) => { console.log("stored settings not loaded:", e.message); return []; });
    console.log(`stored settings loaded: ${applied.length}`);
  }
  const only = (process.env.IMPORT_SUPPLIERS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const rows = await db.supplier.findMany({
    where: { enabled: true, connectionStatus: "CONNECTED", kind: { not: "MOCK" }, ...(only.length ? { code: { in: only } } : {}) },
    orderBy: { code: "asc" },
  });
  if (rows.length === 0) console.log("no enabled, tested suppliers to import from");

  for (let i = 0; i < rows.length; i++) {
    const code = rows[i].code;
    const adapter = await adapterFor(db, code);
    if (!adapter) { console.log(`${code}: no usable keys in this environment, skipped`); continue; }
    // Share the remaining time between the suppliers still to run; a tenth of each share refreshes stock and prices.
    const share = Math.max(0, importDeadline - Date.now()) / (rows.length - i);
    // CJ: every category, one more page each night, least recently visited first, so the whole catalogue gets covered.
    // CJ: walk its real category tree (one request for the tree); text keywords only fill in if the tree is unavailable.
    const tree = code === "cj" && adapter.categoryKeywords ? await adapter.categoryKeywords().catch(() => [] as string[]) : [];
    if (code === "cj") console.log(`cj: ${tree.length} categories to walk`);
    const keywords = adapter.listCatalogPage ? undefined
      : code === "cj" ? await oldestFirst(db, code, [...tree, ...CJ_CATEGORY_KEYWORDS, ...DISCOVERY_KEYWORDS])
      : DISCOVERY_KEYWORDS;
    const r = await importFromSupplier(db, adapter, {
      keywords,
      pageSize: 50,
      deadline: Date.now() + Math.floor(share * 0.9),
      resume: true,
      maxDatabaseBytes: Number(process.env.IMPORT_MAX_DB_MB ?? 850) * 1048576,
      skipCheckedWithinMs: 3 * 86_400_000,
      ...(code === "cj" ? { pagesPerVisit: 1 } : {}),
    }).catch((e: Error) => ({ error: e.message }));
    if ("error" in r) console.log(JSON.stringify({ supplier: code, importError: r.error.slice(0, 300) }));
    else console.log(JSON.stringify({ supplier: code, scanned: r.scanned, published: r.published, excluded: r.excluded, held: r.held, merged: r.merged, errors: r.errors.length, firstError: r.errors[0]?.message?.slice(0, 200) }));
  }
  // Stock and price sync and the recall feeds run here as managed jobs (same leases, retries and owner alerts as
  // everywhere else), because they do not fit the web host's short cron requests.
  const { runManagedJob } = await import("../src/lib/automation/scheduler");
  const owner = `actions-${process.env.GITHUB_RUN_ID ?? "local"}`;
  // IMPORT_JOBS picks which managed jobs run after the import (default both). Short local slices use IMPORT_JOBS=sync,
  // because a full recall check takes about 9 minutes and would be cut off by the slice's own timeout.
  const wanted = (process.env.IMPORT_JOBS ?? "sync,recalls").split(",").map((j) => j.trim()).filter((j): j is "sync" | "recalls" => j === "sync" || j === "recalls");
  for (const job of wanted) {
    const left = Math.max(60_000, deadline - Date.now());
    const r = await runManagedJob(job, { owner, trigger: "worker", db, syncBudgetMs: Math.max(60_000, left - 30_000) }).catch((e: Error) => ({ error: e.message }));
    console.log(JSON.stringify({ job, result: r }).slice(0, 400));
  }
  const total = await db.product.count({ where: { published: true } });
  console.log(`published products in the store: ${total}`);
  await db.$disconnect();
}

void main().catch((e) => { console.error("import failed:", (e as Error).message); process.exit(1); });
