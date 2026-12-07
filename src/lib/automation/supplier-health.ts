import type { PrismaClient } from "@prisma/client";
import { raiseAlert, resolveAlerts } from "./alerts";
import { backoffDelayMs, policyFor } from "./jobs";

/**
 * Per-supplier failure tracking inside a job. A supplier whose part of a job fails is backed off on its own
 * schedule and, after the job's maxAttempts, dead-lettered for that job only. Other suppliers keep running.
 */

/** Why one supplier's part of a job counts as failed, or null when it worked (fully or partly). */
export function partFailure(p: unknown): string | null {
  const o = p as { error?: string; skipped?: string; scanned?: number; checked?: number; errors?: ({ message?: string } | string)[] } | null;
  if (!o || typeof o !== "object" || o.skipped) return null;
  if (o.error) return o.error;
  const errs = (o.errors ?? []).map((e) => (typeof e === "string" ? e : e.message ?? ""));
  const pageFailed = (m: string) => m.startsWith("search failed") || m.startsWith("catalogue page failed");
  if (o.scanned === 0 && errs.some(pageFailed)) return errs.find(pageFailed) ?? errs[0];
  if (typeof o.checked === "number" && o.checked > 0 && errs.length >= o.checked && !errs.some((m) => m.startsWith("time budget"))) return errs[0];
  return null;
}

export type SupplierGate = { run: true } | { run: false; reason: string };

export async function supplierGate(db: PrismaClient, job: string, supplier: string, now = new Date()): Promise<SupplierGate> {
  const st = await db.supplierJobState.findUnique({ where: { job_supplier: { job, supplier } } });
  if (!st) return { run: true };
  if (st.deadLetteredAt) return { run: false, reason: "dead-lettered for this job" };
  if (st.nextAttemptAt && st.nextAttemptAt > now) return { run: false, reason: `backing off until ${st.nextAttemptAt.toISOString()}` };
  return { run: true };
}

export async function recordSupplierOutcome(db: PrismaClient, job: string, supplier: string, error: string | null, now = new Date(), rng: () => number = Math.random) {
  const key = { job_supplier: { job, supplier } };
  if (!error) {
    const had = await db.supplierJobState.findUnique({ where: key });
    if (had && (had.consecutiveFailures > 0 || had.deadLetteredAt)) {
      await resolveAlerts(db, `supplier.failing:${job}:${supplier}`, now);
      await resolveAlerts(db, `supplier.dead:${job}:${supplier}`, now);
    }
    await db.supplierJobState.upsert({ where: key, update: { consecutiveFailures: 0, nextAttemptAt: null, deadLetteredAt: null, lastError: null, lastSuccessAt: now }, create: { job, supplier, lastSuccessAt: now } });
    return { failures: 0, dead: false };
  }
  const p = policyFor(job);
  const prev = await db.supplierJobState.findUnique({ where: key });
  const failures = (prev?.consecutiveFailures ?? 0) + 1;
  const dead = failures >= p.maxAttempts;
  const nextAttemptAt = dead ? null : new Date(now.getTime() + backoffDelayMs(failures, p.backoffBaseMs, p.backoffCapMs, rng));
  const data = { consecutiveFailures: failures, nextAttemptAt, deadLetteredAt: dead ? now : null, lastError: error.slice(0, 1000) };
  await db.supplierJobState.upsert({ where: key, update: data, create: { job, supplier, ...data } });
  if (dead) {
    await raiseAlert(db, { kind: "supplier.dead", severity: "needs_attention", dedupeKey: `supplier.dead:${job}:${supplier}`, subject: `${supplier} / ${job}`, message: `Supplier "${supplier}" failed the ${job} job ${failures} times in a row and was dead-lettered for it. Other suppliers continue. Last error: ${error.slice(0, 300)}` }, now);
  } else if (failures >= p.alertAfter) {
    await raiseAlert(db, { kind: "supplier.failing", severity: "warning", dedupeKey: `supplier.failing:${job}:${supplier}`, subject: `${supplier} / ${job}`, message: `Supplier "${supplier}" has failed the ${job} job ${failures} times in a row (next try ${nextAttemptAt?.toISOString()}). Last error: ${error.slice(0, 300)}` }, now);
  }
  return { failures, dead };
}

/** Owner action: clear a supplier's dead-letter and streak for one job. */
export async function retrySupplierJob(db: PrismaClient, job: string, supplier: string) {
  await resolveAlerts(db, `supplier.dead:${job}:${supplier}`);
  await resolveAlerts(db, `supplier.failing:${job}:${supplier}`);
  return db.supplierJobState.upsert({
    where: { job_supplier: { job, supplier } },
    update: { consecutiveFailures: 0, nextAttemptAt: null, deadLetteredAt: null },
    create: { job, supplier },
  });
}

/**
 * Runs one supplier's part of a job behind its gate and records the outcome. Never throws: a thrown error becomes
 * `{ error }` so the other suppliers are unaffected.
 */
export async function runForSupplier<T>(db: PrismaClient, job: string, supplier: string, fn: () => Promise<T>): Promise<T | { supplier: string; skipped: string } | { error: string }> {
  const gate = await supplierGate(db, job, supplier);
  if (!gate.run) return { supplier, skipped: gate.reason };
  let out: T | { error: string };
  try {
    out = await fn();
  } catch (e) {
    out = { error: `${supplier}: ${(e as Error).message}` };
  }
  await recordSupplierOutcome(db, job, supplier, partFailure(out)).catch(() => {});
  return out;
}
