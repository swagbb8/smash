import type { PrismaClient } from "@prisma/client";
import type { SupplierAdapter } from "../supplier/types";
import { importFromSupplier } from "./import";
import { syncSupplierInventory } from "./sync";
import { syncTracking } from "./fulfillment";
import { withRateBudget } from "./rate";
import { runLeased, newOwnerId } from "./jobs";

export const MANUAL_KEYWORDS = ["", "clothing", "electronics", "pet", "home", "tools", "beauty", "kitchen", "car"];

/**
 * Owner-run supplier operation from the admin. It goes through the same safety rails as automation:
 *  - every supplier read draws from the shared per-supplier rate budget (it waits briefly, then stops), so
 *    clicking the button repeatedly cannot exceed the supplier's limit, even while the worker is running;
 *  - imports use the discovery cursor (per keyword), so each click continues where the last one stopped;
 *  - the operation holds a lease named manual-<op>:<code>, so a double click does not run it twice at once;
 *  - a short time budget keeps the request inside a server-action timeout.
 */
export async function runSupplierOperation(
  db: PrismaClient,
  adapters: Map<string, SupplierAdapter>,
  code: string,
  op: "import" | "sync" | "tracking",
  opts: { budgetMs?: number; perMinute?: number; maxWaitMs?: number; keywords?: string[] } = {},
): Promise<string> {
  const raw = adapters.get(code);
  if (!raw) return `${code}: not configured or disabled`;
  const limited = (a: SupplierAdapter) => withRateBudget(db, a, { perMinute: opts.perMinute, maxWaitMs: opts.maxWaitMs ?? 15_000 });
  const adapter = limited(raw);
  // Serverless requests are cut off at ~26-30 s (Netlify), so a button press there does ~18 s of work; the cursor resumes next time.
  const deadline = Date.now() + (opts.budgetMs ?? (process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.NETLIFY ? 18_000 : 60_000));
  const r = await runLeased(db, `manual-${op}:${code}`, newOwnerId("admin"), async () => {
    if (op === "import") {
      const rep = await importFromSupplier(db, adapter, { keywords: opts.keywords ?? MANUAL_KEYWORDS, pageSize: 50, deadline, resume: true });
      const from = Object.entries(rep.resumedFrom ?? {}).map(([k, p]) => `${k || "(all)"}@p${p}`).join(" ");
      const budget = rep.errors.find((e) => e.message.includes("rate budget"));
      return `import ${code}: scanned ${rep.scanned}, published ${rep.published}, excluded ${rep.excluded}, merged ${rep.merged}, errors ${rep.errors.length}` +
        (from ? `; resumed ${from}` : "; every keyword is already fully scanned (next pass after the rescan interval)") +
        (rep.complete ? "" : "; stopped early, click again to continue") + (budget ? "; supplier rate budget reached, try again in a minute" : "");
    }
    if (op === "sync") {
      const rep = await syncSupplierInventory(db, adapter, undefined, { deadline });
      return `sync ${code}: checked ${rep.checked}, unpublished ${rep.unpublished}, errors ${rep.errors.length}`;
    }
    const all = new Map([...adapters].map(([k, a]) => [k, limited(a)]));
    const rep = await syncTracking(db, all);
    return `tracking: checked ${rep.checked}, updated ${rep.updated}, errors ${rep.errors.length}`;
  }, { trigger: "manual", force: true, maxConcurrent: Number.MAX_SAFE_INTEGER });
  if (r.status === "skipped") return `${op} ${code}: already running, try again shortly`;
  if (r.status === "failed") return `${op} ${code} failed: ${r.error}`;
  return r.result as string;
}
