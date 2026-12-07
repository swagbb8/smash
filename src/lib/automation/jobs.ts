import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { raiseAlert, resolveAlerts } from "./alerts";

/**
 * Job runtime: leases, heartbeats, retries with exponential backoff and jitter, dead-lettering, pause/resume.
 *
 * One JobState row per job holds the lease. It is taken inside a transaction guarded by a Postgres advisory lock,
 * so two processes (worker, cron endpoint, admin button) can never both run the same job, and at most
 * MAX_CONCURRENT_JOBS different jobs run at once. A lease that is not heartbeated expires; the next caller
 * marks the abandoned run, counts it as a failure and takes over.
 */

export interface JobPolicy {
  /** Time between successful runs. */
  intervalMs: number;
  /** Lease length; the heartbeat renews it every third of this. A crashed process is recovered after this long. */
  leaseMs: number;
  /** Consecutive failures before the job is dead-lettered (automatic runs stop until the owner retries it). */
  maxAttempts: number;
  /** Failures before an alert is raised. */
  alertAfter: number;
  backoffBaseMs: number;
  backoffCapMs: number;
}

const base = { maxAttempts: 6, alertAfter: 3, backoffBaseMs: 30_000, backoffCapMs: 30 * 60_000 };
export const JOB_POLICIES: Record<string, JobPolicy> = {
  fulfil: { ...base, intervalMs: 2 * 60_000, leaseMs: 5 * 60_000 },
  retry: { ...base, intervalMs: 2 * 60_000, leaseMs: 5 * 60_000 },
  sync: { ...base, intervalMs: 15 * 60_000, leaseMs: 10 * 60_000 },
  tracking: { ...base, intervalMs: 30 * 60_000, leaseMs: 10 * 60_000 },
  reprice: { ...base, intervalMs: 60 * 60_000, leaseMs: 15 * 60_000 },
  discover: { ...base, intervalMs: 6 * 60 * 60_000, leaseMs: 30 * 60_000, backoffBaseMs: 2 * 60_000, backoffCapMs: 2 * 3_600_000 },
  watchdog: { ...base, intervalMs: 5 * 60_000, leaseMs: 5 * 60_000 },
  email: { ...base, intervalMs: 60_000, leaseMs: 5 * 60_000 },
  // Recall feeds (openFDA, CPSC). FDA data updates weekly; CPSC publishes on weekdays. Needs no supplier.
  recalls: { ...base, intervalMs: 6 * 60 * 60_000, leaseMs: 15 * 60_000, backoffBaseMs: 5 * 60_000, backoffCapMs: 2 * 3_600_000 },
};
export const DEFAULT_POLICY_FALLBACK: JobPolicy = { ...base, intervalMs: 10 * 60_000, leaseMs: 10 * 60_000 };
/**
 * AUTOMATION_LEASE_MS shortens every lease (minimum 3 s): a dead process is then recovered sooner, at the cost of
 * more heartbeat writes. Used by the process crash test; the defaults suit production.
 */
export function policyFor(job: string): JobPolicy {
  const p = JOB_POLICIES[job] ?? DEFAULT_POLICY_FALLBACK;
  const lease = Number(process.env.AUTOMATION_LEASE_MS);
  return Number.isFinite(lease) && lease > 0 ? { ...p, leaseMs: Math.max(3_000, Math.min(p.leaseMs, lease)) } : p;
}

/** Different jobs allowed to run at the same moment, across all processes. */
export const MAX_CONCURRENT_JOBS = Number(process.env.AUTOMATION_MAX_CONCURRENCY) > 0 ? Number(process.env.AUTOMATION_MAX_CONCURRENCY) : 3;

const ADVISORY_LOCK_KEY = 7_320_001;

/**
 * Exponential backoff with equal jitter: half the exponential delay is fixed, half is random, so retries of
 * many jobs do not line up. attempt is 1 for the first failure. rng is injectable for tests.
 */
export function backoffDelayMs(attempt: number, baseMs: number, capMs: number, rng: () => number = Math.random): number {
  const exp = Math.min(capMs, baseMs * 2 ** (Math.max(1, Math.floor(attempt)) - 1));
  return Math.round(exp / 2 + rng() * (exp / 2));
}

export type AcquireResult =
  | { ok: true; runId: string; attempt: number; recovered: boolean }
  | { ok: false; reason: "paused" | "dead-lettered" | "locked" | "concurrency-limit" };

type Tx = Prisma.TransactionClient;

/** Marks the run behind an expired lease as abandoned and charges it as a failure. Called inside the lock. */
async function reapExpired(tx: Tx, job: string, now: Date, rng: () => number): Promise<boolean> {
  const st = await tx.jobState.findUnique({ where: { job } });
  if (!st || !st.leaseExpiresAt || st.leaseExpiresAt > now) return false;
  const p = policyFor(job);
  if (st.currentRunId) {
    await tx.jobRun.updateMany({ where: { id: st.currentRunId, status: "RUNNING" }, data: { status: "ABANDONED", finishedAt: now, error: "lease expired: the process running this job stopped heartbeating (crash, kill or lost connection)" } });
  }
  const failures = st.consecutiveFailures + 1;
  await applyFailure(tx, job, failures, "lease expired (process died mid-job)", now, rng, p);
  await tx.jobState.update({ where: { job }, data: { leaseOwner: null, leaseExpiresAt: null, currentRunId: null, heartbeatAt: null } });
  await raiseAlert(tx, { kind: "lease.recovered", dedupeKey: `lease.recovered:${job}`, subject: job, message: `Job "${job}" stopped mid-run (lease expired) and was recovered. Jobs are idempotent, so the next run resumes safely.`, detail: { previousOwner: st.leaseOwner, runId: st.currentRunId } }, now);
  return true;
}

/** Records a failure on the job: schedules the retry, or dead-letters it, and raises alerts. */
async function applyFailure(tx: Tx, job: string, failures: number, error: string, now: Date, rng: () => number, p: JobPolicy) {
  const dead = failures >= p.maxAttempts;
  const nextRunAt = dead ? null : new Date(now.getTime() + backoffDelayMs(failures, p.backoffBaseMs, p.backoffCapMs, rng));
  await tx.jobState.update({
    where: { job },
    data: { consecutiveFailures: failures, lastStatus: dead ? "DEAD" : "FAILED", lastError: error.slice(0, 1000), lastRunAt: now, nextRunAt, deadLetteredAt: dead ? now : null },
  });
  if (dead) {
    await raiseAlert(tx, { kind: "job.dead", dedupeKey: `job.dead:${job}`, subject: job, message: `Job "${job}" failed ${failures} times in a row and was dead-lettered. Automatic runs are stopped until you retry it. Last error: ${error.slice(0, 300)}` }, now);
  } else if (failures >= p.alertAfter) {
    await raiseAlert(tx, { kind: "job.failing", dedupeKey: `job.failing:${job}`, subject: job, message: `Job "${job}" has failed ${failures} times in a row (next retry ${nextRunAt?.toISOString()}). Last error: ${error.slice(0, 300)}` }, now);
  }
}

export async function ensureJobState(db: PrismaClient, job: string) {
  const p = policyFor(job);
  await db.jobState.createMany({ data: [{ job, intervalMs: p.intervalMs }], skipDuplicates: true });
  return db.jobState.findUniqueOrThrow({ where: { job } });
}

/**
 * Takes the lease for a job. `force` (manual runs) bypasses pause and dead-letter, never an active lease.
 */
export async function acquireLease(
  db: PrismaClient,
  job: string,
  owner: string,
  opts: { trigger?: string; force?: boolean; now?: Date; maxConcurrent?: number; rng?: () => number } = {},
): Promise<AcquireResult> {
  const now = opts.now ?? new Date();
  const p = policyFor(job);
  const rng = opts.rng ?? Math.random;
  await ensureJobState(db, job);
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ADVISORY_LOCK_KEY})`;
    const recovered = await reapExpired(tx, job, now, rng);
    const st = await tx.jobState.findUniqueOrThrow({ where: { job } });
    if (st.leaseExpiresAt && st.leaseExpiresAt > now) return { ok: false as const, reason: "locked" as const };
    if (!opts.force && st.paused) return { ok: false as const, reason: "paused" as const };
    if (!opts.force && st.deadLetteredAt) return { ok: false as const, reason: "dead-lettered" as const };
    const active = await tx.jobState.count({ where: { leaseExpiresAt: { gt: now }, job: { not: job } } });
    if (active >= (opts.maxConcurrent ?? MAX_CONCURRENT_JOBS)) return { ok: false as const, reason: "concurrency-limit" as const };
    // A forced run of a dead-lettered job starts a fresh streak: if it fails again it is retried with backoff
    // from attempt 1 instead of being dead-lettered straight back.
    const resetStreak = !!(opts.force && st.deadLetteredAt);
    const attempt = resetStreak ? 1 : st.consecutiveFailures + 1;
    const run = await tx.jobRun.create({ data: { job, status: "RUNNING", attempt, trigger: opts.trigger ?? "worker", owner, startedAt: now, heartbeatAt: now } });
    await tx.jobState.update({
      where: { job },
      data: { leaseOwner: owner, leaseExpiresAt: new Date(now.getTime() + p.leaseMs), heartbeatAt: now, currentRunId: run.id, lastRunAt: now, ...(resetStreak ? { deadLetteredAt: null, consecutiveFailures: 0, lastStatus: null } : {}) },
    });
    return { ok: true as const, runId: run.id, attempt, recovered };
  });
}

/** Renews the lease. False means the lease was lost (expired and taken over): the caller must stop. */
export async function heartbeat(db: PrismaClient, job: string, runId: string, owner: string, now = new Date()): Promise<boolean> {
  const p = policyFor(job);
  const n = await db.$executeRaw`UPDATE "JobState" SET "heartbeatAt" = ${now}, "leaseExpiresAt" = ${new Date(now.getTime() + p.leaseMs)}
    WHERE "job" = ${job} AND "currentRunId" = ${runId} AND "leaseOwner" = ${owner}`;
  if (n === 1) await db.jobRun.updateMany({ where: { id: runId, status: "RUNNING" }, data: { heartbeatAt: now } });
  return n === 1;
}

/** Ends a run. If the lease was already taken over, the run was marked abandoned and nothing more is written. */
export async function finishRun(
  db: PrismaClient,
  job: string,
  runId: string,
  owner: string,
  outcome: { ok: true; result?: unknown } | { ok: false; error: string },
  opts: { now?: Date; rng?: () => number } = {},
): Promise<{ lost: boolean }> {
  const now = opts.now ?? new Date();
  const p = policyFor(job);
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ADVISORY_LOCK_KEY})`;
    const st = await tx.jobState.findUnique({ where: { job } });
    if (!st || st.currentRunId !== runId || st.leaseOwner !== owner) return { lost: true };
    const run = await tx.jobRun.findUnique({ where: { id: runId } });
    const durationMs = run ? now.getTime() - run.startedAt.getTime() : null;
    await tx.jobRun.update({
      where: { id: runId },
      data: outcome.ok
        ? { status: "SUCCEEDED", finishedAt: now, durationMs, result: JSON.parse(JSON.stringify(outcome.result ?? null)) }
        : { status: "FAILED", finishedAt: now, durationMs, error: outcome.error.slice(0, 2000) },
    });
    await tx.jobState.update({ where: { job }, data: { leaseOwner: null, leaseExpiresAt: null, currentRunId: null, heartbeatAt: null } });
    if (outcome.ok) {
      await tx.jobState.update({
        where: { job },
        data: { consecutiveFailures: 0, lastStatus: "SUCCEEDED", lastError: null, lastRunAt: now, lastSuccessAt: now, nextRunAt: new Date(now.getTime() + p.intervalMs), deadLetteredAt: null },
      });
      await resolveAlerts(tx, `job.failing:${job}`, now);
      await resolveAlerts(tx, `job.dead:${job}`, now);
      await resolveAlerts(tx, `lease.recovered:${job}`, now);
    } else {
      await applyFailure(tx, job, st.consecutiveFailures + 1, outcome.error, now, opts.rng ?? Math.random, p);
    }
    return { lost: false };
  });
}

/** Jobs that may start now: not paused, not dead-lettered, not leased, and due. */
export async function dueJobs(db: PrismaClient, jobs: string[], now = new Date()): Promise<string[]> {
  for (const j of jobs) await ensureJobState(db, j);
  const rows = await db.jobState.findMany({
    where: { job: { in: jobs }, paused: false, deadLetteredAt: null, AND: [{ OR: [{ nextRunAt: null }, { nextRunAt: { lte: now } }] }, { OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }] }] },
    orderBy: [{ nextRunAt: { sort: "asc", nulls: "first" } }],
  });
  return rows.map((r) => r.job);
}

export type ManagedResult =
  | { job: string; status: "skipped"; reason: string }
  | { job: string; status: "succeeded"; runId: string; result: unknown }
  | { job: string; status: "failed"; runId: string; error: string; lost?: boolean };

export function newOwnerId(kind: string): string {
  return `${kind}:${process.pid}:${randomUUID().slice(0, 8)}`;
}

/**
 * Runs `fn` under a lease with a heartbeat. Any throw is a failure that is scheduled for retry with backoff.
 * `fn` receives a `lost()` probe that turns true if the heartbeat could not renew the lease.
 */
export async function runLeased<T>(
  db: PrismaClient,
  job: string,
  owner: string,
  fn: (ctx: { runId: string; attempt: number; lost: () => boolean }) => Promise<T>,
  opts: { trigger?: string; force?: boolean; now?: Date; heartbeatMs?: number; maxConcurrent?: number; rng?: () => number } = {},
): Promise<ManagedResult> {
  const lease = await acquireLease(db, job, owner, opts);
  if (!lease.ok) return { job, status: "skipped", reason: lease.reason };
  let lostLease = false;
  const beat = setInterval(() => {
    heartbeat(db, job, lease.runId, owner).then((ok) => { if (!ok) lostLease = true; }, () => {});
  }, opts.heartbeatMs ?? Math.max(1000, Math.floor(policyFor(job).leaseMs / 3)));
  beat.unref?.();
  try {
    const result = await fn({ runId: lease.runId, attempt: lease.attempt, lost: () => lostLease });
    clearInterval(beat);
    const r = await finishRun(db, job, lease.runId, owner, { ok: true, result }, { rng: opts.rng });
    if (r.lost) return { job, status: "failed", runId: lease.runId, error: "lease lost before the run finished", lost: true };
    return { job, status: "succeeded", runId: lease.runId, result };
  } catch (e) {
    clearInterval(beat);
    const error = (e as Error).message || String(e);
    const r = await finishRun(db, job, lease.runId, owner, { ok: false, error }, { rng: opts.rng }).catch(() => ({ lost: true }));
    return { job, status: "failed", runId: lease.runId, error, lost: r.lost || undefined };
  }
}

/** Owner actions. All return the new state. */
export async function setPaused(db: PrismaClient, job: string, paused: boolean) {
  await ensureJobState(db, job);
  return db.jobState.update({ where: { job }, data: { paused } });
}

/** Clears the dead-letter flag and failure streak so the job runs again at once. */
export async function retryDeadJob(db: PrismaClient, job: string) {
  await ensureJobState(db, job);
  await resolveAlerts(db, `job.dead:${job}`);
  return db.jobState.update({ where: { job }, data: { deadLetteredAt: null, consecutiveFailures: 0, nextRunAt: new Date(), lastStatus: null } });
}

export async function acknowledgeAlert(db: PrismaClient, id: string) {
  return db.automationAlert.update({ where: { id }, data: { acknowledgedAt: new Date(), resolvedAt: new Date() } });
}

/** Housekeeping: old run history, old rate windows, old resolved alerts. */
export async function pruneAutomationData(db: PrismaClient, now = new Date(), keepDays = 30) {
  const cutoff = new Date(now.getTime() - keepDays * 86_400_000);
  const runs = await db.jobRun.deleteMany({ where: { startedAt: { lt: cutoff }, status: { not: "RUNNING" } } });
  const alerts = await db.automationAlert.deleteMany({ where: { resolvedAt: { lt: new Date(now.getTime() - 90 * 86_400_000) } } });
  return { runs: runs.count, alerts: alerts.count };
}

/** Recovers every job whose lease expired (its process died) without running anything. Returns the jobs recovered. */
export async function recoverStaleLeases(db: PrismaClient, now = new Date(), rng: () => number = Math.random): Promise<string[]> {
  const stale = await db.jobState.findMany({ where: { leaseExpiresAt: { lte: now } }, select: { job: true } });
  const out: string[] = [];
  for (const { job } of stale) {
    const did = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ADVISORY_LOCK_KEY})`;
      return reapExpired(tx, job, now, rng);
    });
    if (did) out.push(job);
  }
  return out;
}
