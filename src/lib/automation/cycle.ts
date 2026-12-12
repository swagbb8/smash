import { db } from "../db";
import { getActiveAdapters, getControls } from "../runtime";
import { importFromSupplier } from "./import";
import { DISCOVERY_KEYWORDS } from "./discovery-keywords";
import { syncSupplierInventory } from "./sync";
import { repriceCatalog } from "./reprice";
import { submitOrderToSuppliers, retryDueSupplierOrders, syncTracking } from "./fulfillment";
import { payDueSupplierOrders, refreshSupplierWallets } from "./supplier-payments";
import { runFinanceSweep } from "../finance/sweep";
import { retryStripeEvents } from "../payments/stripe-events";
import { runRecallCheck } from "../compliance/recalls/job";
import { rebuildKits } from "../kits/builder";
import { refreshTrendScores } from "../storefront/trending";
import { runReturnsSweep } from "../returns/sweep";
import { runEmailDelivery } from "../email/delivery";
import { runOwnerAlertSweep } from "../email/owner-alerts";
import { scanAdminAlerts } from "../email/alerts";
import { pruneAuthTokens } from "../accounts/tokens";
import { withRateBudget, pruneRateWindows } from "./rate";
import { detectStuckOrders } from "./stuck";
import { pruneAutomationData, recoverStaleLeases } from "./jobs";
import { getAutomationSettings } from "./limits";
import { scanOrderFailures } from "./order-failures";
import { scoreSuppliers } from "./reliability";
import type { SupplierAdapter } from "../supplier/types";
import { partFailure, runForSupplier } from "./supplier-health";

import { JOB_NAMES, type JobName } from "./cycle-names";
export { JOB_NAMES, type JobName };

/**
 * Decides whether a job result means the job failed (and should be retried with backoff) rather than finished.
 * Only a total failure counts: every supplier that ran errored, or nothing could be read at all. A partial failure
 * (one supplier down) is handled per supplier (supplier-health.ts) and does not trip the job-level retry/dead-letter.
 * Suppliers skipped because they are backing off or dead-lettered are ignored.
 */
export function failureOf(result: unknown): string | null {
  if (!result || typeof result !== "object") return null;
  const r = result as { skipped?: string; result?: unknown };
  const body = "result" in r ? r.result : result;
  const parts: unknown[] = Array.isArray(body) ? body : body && typeof body === "object" && Array.isArray((body as { imports?: unknown[] }).imports) ? (body as { imports: unknown[] }).imports : [];
  const ran = parts.filter((p) => !(p && typeof p === "object" && "skipped" in p));
  if (ran.length === 0) return null;
  const msgs: string[] = [];
  for (const p of ran) {
    const f = partFailure(p);
    if (!f) return null; // at least one part worked
    msgs.push(f);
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
    const suspended = new Set((await db.supplierReliability.findMany({ where: { suspendedAt: { not: null } }, select: { supplier: { select: { code: true } } } })).map((r) => r.supplier.code));
    const imports = await Promise.all([...adapters.values()].map((a) => suspended.has(a.code)
      ? Promise.resolve({ supplier: a.code, skipped: "supplier suspended" })
      : runForSupplier(db, "discover", a.code, () => importFromSupplier(db, a, { keywords: a.listCatalogPage ? undefined : DISCOVERY_KEYWORDS, deadline, resume: true }))));
    // Trending follows paid orders, so it refreshes with discovery. It has no scheduler of its own.
    const trending = await isolate("trending", refreshTrendScores(db));
    // Kits are refilled from the new catalogue at most every six hours (rebuildKits checks the time itself).
    const kits = await isolate("kits", rebuildKits(db));
    result = { imports, trending, kits };
  } else if (job === "recalls") {
    // openFDA food/drug/device enforcement and CPSC. Quarantines matches and notifies the owner; needs no supplier.
    // Wrapped in a list so failureOf() sees a total failure (every feed down) and the runtime retries with backoff.
    // RECALL_FEEDS=off disables live feed calls (set in the test config so no test reaches the network).
    result = process.env.RECALL_FEEDS === "off" ? [{ skipped: "recall feeds disabled (RECALL_FEEDS=off)" }] : [await isolate("recalls", runRecallCheck(db).then((r) => {
      if (Object.keys(r.fetched).length === 0 && r.errors.length > 0) throw new Error(`every recall feed failed: ${r.errors.slice(0, 2).join("; ")}`);
      return r;
    }))];
  } else if (job === "sync") {
    const deadline = Date.now() + (opts.syncBudgetMs ?? 8 * 60_000);
    result = await Promise.all([...adapters.values()].map((a) => runForSupplier(db, "sync", a.code, () => syncSupplierInventory(db, a, undefined, { deadline }))));
  } else if (job === "reprice") {
    result = await isolate("reprice", getAutomationSettings(db).then((st) => repriceCatalog(db, { maxChangePct: st.maxPriceChangePct })));
  } else if (job === "fulfil") {
    const paid = await db.order.findMany({ where: { status: { in: ["PAID", "ON_HOLD"] } }, select: { id: true }, take: 50, orderBy: { createdAt: "asc" } });
    const out = [];
    for (const o of paid) out.push({ orderId: o.id, results: await isolate(o.id, submitOrderToSuppliers(db, o.id, adapters, controls)) });
    await scanOrderFailures(db).catch(() => {});
    const payments = await isolate("supplier-payments", payDueSupplierOrders(db, adapters));
    const wallets = await isolate("wallets", refreshSupplierWallets(db, adapters));
    result = { orders: out, payments, wallets };
  } else if (job === "retry") {
    // Failed Stripe webhooks and failed supplier submissions, each only once its backoff time has passed.
    const stripeDeps = { fulfil: (orderId: string) => submitOrderToSuppliers(db, orderId, adapters, controls) };
    result = {
      stripe: await isolate("stripe", retryStripeEvents(db, stripeDeps)),
      suppliers: await isolate("suppliers", retryDueSupplierOrders(db, adapters, controls)),
      returns: await isolate("returns", runReturnsSweep(db, adapters)),
      payments: await isolate("supplier-payments", payDueSupplierOrders(db, adapters)),
      // Checkout holds, Stripe ledger sync, owner payouts (each guarded; nothing pays out unless authorized).
      finance: await isolate("finance", runFinanceSweep(db, controls)),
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
  const orderFailures = await scanOrderFailures(db);
  const reliability = await scoreSuppliers(db);
  const pruned = { ...(await pruneAutomationData(db)), rateWindows: await pruneRateWindows(db) };
  const result = { recoveredLeases: recovered, orderFailures, reliability, stuck: { paidNoSupplierOrder: stuck.paidNoSupplierOrder.length, pendingSupplierOrders: stuck.pendingSupplierOrders.length, unshipped: stuck.unshipped.length, flagged: stuck.flagged.length }, pruned };
  return { job: "watchdog" as const, result };
}
