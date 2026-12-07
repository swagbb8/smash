import type { PrismaClient } from "@prisma/client";
import { db as defaultDb } from "../db";
import { getControls } from "../runtime";
import { JOB_NAMES, failureOf, runJob, type JobName } from "./cycle";
import { dueJobs, runLeased, type ManagedResult } from "./jobs";

/**
 * Runs one job under a lease with retries/backoff bookkeeping. This is the single entry point used by the worker,
 * the cron endpoint and the admin "run now" button, so they all share locks, concurrency limits and history.
 * Emergency shutdown stops everything except the watchdog (detection only).
 */
export async function runManagedJob(
  job: JobName,
  opts: { owner: string; trigger: "worker" | "cron" | "manual"; force?: boolean; db?: PrismaClient; discoverBudgetMs?: number; syncBudgetMs?: number; run?: typeof runJob },
): Promise<ManagedResult> {
  const db = opts.db ?? defaultDb;
  if (job !== "watchdog") {
    const controls = await getControls(db);
    if (controls.emergencyShutdown) return { job, status: "skipped", reason: "emergency shutdown active" };
  }
  const run = opts.run ?? runJob;
  return runLeased(db, job, opts.owner, async () => {
    const out = await run(job, { discoverBudgetMs: opts.discoverBudgetMs, syncBudgetMs: opts.syncBudgetMs });
    const err = failureOf(out);
    if (err) throw new Error(err);
    return out;
  }, { trigger: opts.trigger, force: opts.force });
}

/**
 * Runs every job that is due, one after another, until the time budget is spent. For the cron endpoint on a
 * serverless host, where each invocation is short. Jobs not reached are still due on the next call.
 */
export async function runDueJobs(opts: { owner: string; trigger: "worker" | "cron" | "manual"; budgetMs: number; db?: PrismaClient; jobs?: JobName[]; run?: typeof runJob }) {
  const db = opts.db ?? defaultDb;
  const deadline = Date.now() + opts.budgetMs;
  const due = await dueJobs(db, opts.jobs ?? JOB_NAMES);
  const out: ManagedResult[] = [];
  // Keep a reserve for finishing writes; a short serverless budget (20 s) keeps ~6.7 s back, the worker's 20 s.
  const reserve = Math.min(20_000, opts.budgetMs / 3);
  for (const job of due as JobName[]) {
    const left = deadline - Date.now();
    if (left < Math.max(2_000, reserve / 2)) break;
    const budget = Math.max(3_000, left - reserve);
    out.push(await runManagedJob(job, { owner: opts.owner, trigger: opts.trigger, db, discoverBudgetMs: budget, syncBudgetMs: budget, run: opts.run }));
  }
  return out;
}
