import { db } from "../db";
import { getActiveAdapters, getControls } from "../runtime";
import { importFromSupplier } from "./import";
import { syncSupplierInventory } from "./sync";
import { repriceCatalog } from "./reprice";
import { submitOrderToSuppliers, retryDueSupplierOrders, syncTracking } from "./fulfillment";
import { retryStripeEvents } from "../payments/stripe-events";
import { runRecallCheck } from "../compliance/recalls/job";
import { refreshTrendScores } from "../storefront/trending";

export type JobName = "discover" | "sync" | "reprice" | "fulfil" | "tracking" | "retry" | "recalls";
export const JOB_NAMES: JobName[] = ["discover", "sync", "reprice", "fulfil", "tracking", "retry", "recalls"];

/**
 * Runs one automation job for every enabled supplier. Each supplier and each order is isolated,
 * so one failure is recorded and the rest continue. Nothing runs during an emergency shutdown.
 */
export async function runJob(job: JobName, opts: { discoverBudgetMs?: number } = {}) {
  const controls = await getControls();
  if (controls.emergencyShutdown) return { job, skipped: "emergency shutdown active" };
  const adapters = await getActiveAdapters();
  const isolate = <T>(label: string, p: Promise<T>) => p.catch((e) => ({ error: `${label}: ${(e as Error).message}` }));
  let result: unknown;
  if (job === "discover") {
    const deadline = Date.now() + (opts.discoverBudgetMs ?? 20 * 60_000);
    const imports = await Promise.all([...adapters.values()].map((a) => isolate(a.code, importFromSupplier(db, a, { deadline }))));
    // Trending follows paid orders, so it refreshes with discovery. It has no scheduler of its own.
    const trending = await isolate("trending", refreshTrendScores(db));
    result = { imports, trending };
  } else if (job === "recalls") {
    // openFDA food/drug/device enforcement and CPSC. Quarantines matches and notifies the owner; needs no supplier.
    result = await isolate("recalls", runRecallCheck(db));
  } else if (job === "sync") {
    result = await Promise.all([...adapters.values()].map((a) => isolate(a.code, syncSupplierInventory(db, a))));
  } else if (job === "reprice") {
    result = await isolate("reprice", repriceCatalog(db));
  } else if (job === "fulfil") {
    const paid = await db.order.findMany({ where: { status: { in: ["PAID", "ON_HOLD"] } }, select: { id: true }, take: 50, orderBy: { createdAt: "asc" } });
    const out = [];
    for (const o of paid) out.push({ orderId: o.id, results: await isolate(o.id, submitOrderToSuppliers(db, o.id, adapters, controls)) });
    result = out;
  } else if (job === "retry") {
    // Failed Stripe webhooks and failed supplier submissions, each only once its backoff time has passed.
    const stripeDeps = { fulfil: (orderId: string) => submitOrderToSuppliers(db, orderId, adapters, controls) };
    result = {
      stripe: await isolate("stripe", retryStripeEvents(db, stripeDeps)),
      suppliers: await isolate("suppliers", retryDueSupplierOrders(db, adapters, controls)),
    };
  } else {
    result = await isolate("tracking", syncTracking(db, adapters));
  }
  await db.auditLog.create({ data: { actor: "worker", action: `job.${job}`, detail: { suppliers: [...adapters.keys()], result: JSON.parse(JSON.stringify(result)) } } }).catch(() => {});
  return { job, result };
}
