import { db } from "../db";
import { getActiveAdapters, getControls } from "../runtime";
import { importFromSupplier } from "./import";
import { syncSupplierInventory } from "./sync";
import { repriceCatalog } from "./reprice";
import { submitOrderToSuppliers, retryDueSupplierOrders, syncTracking } from "./fulfillment";
import { retryStripeEvents } from "../payments/stripe-events";
import { refreshTrendScores } from "../storefront/trending";
import { runEmailDelivery } from "../email/delivery";
import { alertJobFailure, extractJobErrors, scanAdminAlerts } from "../email/alerts";
import { pruneAuthTokens } from "../accounts/tokens";

export type JobName = "discover" | "sync" | "reprice" | "fulfil" | "tracking" | "retry" | "email";
export const JOB_NAMES: JobName[] = ["discover", "sync", "reprice", "fulfil", "tracking", "retry", "email"];

/**
 * Runs one automation job for every enabled supplier. Each supplier and each order is isolated,
 * so one failure is recorded and the rest continue. Nothing runs during an emergency shutdown.
 */
export async function runJob(job: JobName, opts: { discoverBudgetMs?: number } = {}) {
  // Email delivery is not supplier spending, so an emergency shutdown must not stop password resets or receipts.
  if (job === "email") return runEmailJob();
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
  // Failures become one queued admin alert per job per hour. Queueing never throws into the job.
  await alertJobFailure(db, job, extractJobErrors(result)).catch(() => {});
  return { job, result };
}

/** Sends due emails, then looks for things the owner must act on and queues alerts for them. */
async function runEmailJob() {
  const delivery = await runEmailDelivery(db);
  const alerts = await scanAdminAlerts(db).catch((e) => ({ error: (e as Error).message }));
  await pruneAuthTokens(db).catch(() => {});
  const result = { delivery, alerts };
  if (delivery.claimed > 0 || delivery.dead > 0) {
    await db.auditLog.create({ data: { actor: "worker", action: "job.email", detail: JSON.parse(JSON.stringify(result)) } }).catch(() => {});
  }
  return { job: "email" as const, result };
}
