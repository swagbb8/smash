import { db } from "../db";
import { getActiveAdapters, getControls } from "../runtime";
import { importFromSupplier } from "./import";
import { syncSupplierInventory } from "./sync";
import { repriceCatalog } from "./reprice";
import { submitOrderToSuppliers, retryDueSupplierOrders, syncTracking } from "./fulfillment";
import { retryStripeEvents } from "../payments/stripe-events";
import { runRecallCheck } from "../compliance/recalls/job";
import { refreshTrendScores } from "../storefront/trending";
import { runReturnsSweep } from "../returns/sweep";
import { runEmailDelivery } from "../email/delivery";
import { runOwnerAlertSweep } from "../email/owner-alerts";
import { scanAdminAlerts } from "../email/alerts";
import { pruneAuthTokens } from "../accounts/tokens";
import { withRateBudget, pruneRateWindows } from "./rate";
import { detectStuckOrders } from "./stuck";
import { pruneAutomationData, recoverStaleLeases } from "./jobs";
import type { SupplierAdapter } from "../supplier/types";

export type JobName = "discover" | "sync" | "reprice" | "fulfil" | "tracking" | "retry" | "watchdog" | "email" | "recalls";
export const JOB_NAMES: JobName[] = ["discover", "sync", "reprice", "fulfil", "tracking", "retry", "watchdog", "email", "recalls"];

/**
 * Decides whether a job result means the job failed (and should be retried with backoff) rather than finished.
 * Only a total failure counts: when every supplier errored, or nothing could be read at all. A partial failure is
 * reported in the result but does not trip the retry/dead-letter machinery.
 */
export function failureOf(result: unknown): string | null {
  if (!result || typeof result !== "object") return null;
  const r = result as { skipped?: string; result?: unknown };
  const body = "result" in r ? r.result : result;
  const parts: unknown[] = Array.isArray(body) ? body : body && typeof body === "object" && Array.isArray((body as { imports?: unknown[] }).imports) ? (body as { imports: unknown[] }).imports : [];
  if (parts.length === 0) return null;
  const msgs: string[] = [];
  for (const p of parts) {
    const o = p as { error?: string; scanned?: number; checked?: number; errors?: ({ message?: string } | string)[] };
    if (o?.error) { msgs.push(o.error); continue; }
    const errs = (o?.errors ?? []).map((e) => (typeof e === "string" ? e : e.message ?? ""));
    if (o?.scanned === 0 && errs.some((m) => m.startsWith("search failed") || m.startsWith("catalogue page failed"))) { msgs.push(errs[0]); continue; }
    if (typeof o?.checked === "number" && o.checked > 0 && errs.length >= o.checked && !errs.some((m) => m.startsWith("time budget"))) { msgs.push(errs[0]); continue; }
    return null; // at least one part worked
  }
  return msgs.slice(0, 3).join("; ") || null;
}

/**
 * Runs one automation job for every enabled supplier. Each supplier and each order is isolated,
 * so one failure is recorded and the rest continue. Nothing runs during an emergency shutdown.
 */
export async function runJob(job: JobName, opts: { discoverBudgetMs?: number; syncBudgetMs?: number } = {}) {
  if (job === "watchdog") return runWatchdog();
  // Email delivery is not supplier spending, so an emergency shutdown must not stop password resets or receipts.
  if (job === "email") return runEmailJob();
  const controls = await getControls();
  if (controls.emergencyShutdown) return { job, skipped: "emergency shutdown active" };
  // Every supplier read draws from a budget shared by all processes, so a worker, a cron call and the admin
  // page together cannot exceed the supplier's rate limit.
  const adapters = new Map<string, SupplierAdapter>([...(await getActiveAdapters())].map(([k, a]) => [k, withRateBudget(db, a)]));
  const isolate = <T>(label: string, p: Promise<T>) => p.catch((e) => ({ error: `${label}: ${(e as Error).message}` }));
  let result: unknown;
  if (job === "discover") {
    const deadline = Date.now() + (opts.discoverBudgetMs ?? 20 * 60_000);
    const imports = await Promise.all([...adapters.values()].map((a) => isolate(a.code, importFromSupplier(db, a, { deadline, resume: true }))));
    // Trending follows paid orders, so it refreshes with discovery. It has no scheduler of its own.
    const trending = await isolate("trending", refreshTrendScores(db));
    result = { imports, trending };
  } else if (job === "recalls") {
    // openFDA food/drug/device enforcement and CPSC. Quarantines matches and notifies the owner; needs no supplier.
    // Wrapped in a list so failureOf() sees a total failure (every feed down) and the runtime retries with backoff.
    // RECALL_FEEDS=off disables live feed calls (set in the test config so no test reaches the network).
    result = process.env.RECALL_FEEDS === "off" ? [{ skipped: "recall feeds disabled (RECALL_FEEDS=off)" }] : [await isolate("recalls", runRecallCheck(db).then((r) => {
      if (Object.keys(r.fetched).length === 0 && r.errors.length > 0) throw new Error(`every recall feed failed: ${r.errors.slice(0, 2).join("; ")}`);
      return r;
    }))];
  } else if (job === "sync") {
    result = await Promise.all([...adapters.values()].map((a) => isolate(a.code, syncSupplierInventory(db, a, undefined, { deadline: Date.now() + (opts.syncBudgetMs ?? 8 * 60_000) }))));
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
      returns: await isolate("returns", runReturnsSweep(db, adapters)),
    };
  } else {
    result = await isolate("tracking", syncTracking(db, adapters));
  }
  await db.auditLog.create({ data: { actor: "worker", action: `job.${job}`, detail: { suppliers: [...adapters.keys()], result: JSON.parse(JSON.stringify(result)) } } }).catch(() => {});
  return { job, result };
}

/** Sends due emails, then looks for things the owner must act on and queues alerts for them. */
async function runEmailJob() {
  const delivery = await runEmailDelivery(db);
  const alerts = await scanAdminAlerts(db).catch((e) => ({ error: (e as Error).message }));
  const owner = await runOwnerAlertSweep(db).catch((e) => ({ error: (e as Error).message }));
  await pruneAuthTokens(db).catch(() => {});
  const result = { delivery, alerts, owner };
  if (delivery.claimed > 0 || delivery.dead > 0) {
    await db.auditLog.create({ data: { actor: "worker", action: "job.email", detail: JSON.parse(JSON.stringify(result)) } }).catch(() => {});
  }
  return { job: "email" as const, result };
}

/** Housekeeping and detection that must keep working even during an emergency shutdown. Read-only toward suppliers. */
export async function runWatchdog() {
  const recovered = await recoverStaleLeases(db);
  const stuck = await detectStuckOrders(db);
  const pruned = { ...(await pruneAutomationData(db)), rateWindows: await pruneRateWindows(db) };
  const result = { recoveredLeases: recovered, stuck: { paidNoSupplierOrder: stuck.paidNoSupplierOrder.length, pendingSupplierOrders: stuck.pendingSupplierOrders.length, unshipped: stuck.unshipped.length, flagged: stuck.flagged.length }, pruned };
  return { job: "watchdog" as const, result };
}
