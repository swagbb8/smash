import type { PrismaClient } from "@prisma/client";
import { db as defaultDb } from "../db";
import { getControls } from "../runtime";
import { JOB_NAMES, type JobName } from "./cycle";
import { dueJobs, newOwnerId, recoverStaleLeases } from "./jobs";
import { runManagedJob } from "./scheduler";

export interface WorkerHandle {
  /** Stops starting new jobs and waits for running ones (up to graceMs). Resolves with the jobs still running, if any. */
  stop(graceMs?: number): Promise<string[]>;
  /** One polling pass; exposed for tests. */
  poll(): Promise<string[]>;
  inflight(): string[];
  owner: string;
}

/**
 * The persistent scheduler. Every pollMs it asks the database which jobs are due and starts each one that this
 * process is not already running; the lease in the database decides whether it really may run, so several worker
 * processes (or a worker plus cron triggers) cooperate safely. State lives in the database, so a restart loses nothing.
 */
export function startWorker(opts: { db?: PrismaClient; pollMs?: number; jobs?: JobName[]; log?: (msg: string) => void; autoPoll?: boolean } = {}): WorkerHandle {
  const db = opts.db ?? defaultDb;
  const jobs = opts.jobs ?? JOB_NAMES;
  const log = opts.log ?? (() => {});
  const owner = newOwnerId("worker");
  const running = new Map<string, Promise<unknown>>();
  let stopping = false;
  let timer: NodeJS.Timeout | undefined;
  let polling = false;

  async function poll(): Promise<string[]> {
    if (stopping || polling) return [];
    polling = true;
    const started: string[] = [];
    try {
      await recoverStaleLeases(db).catch(() => {});
      const controls = await getControls(db);
      const due = (await dueJobs(db, jobs)) as JobName[];
      for (const job of due) {
        if (running.has(job)) continue;
        if (controls.emergencyShutdown && job !== "watchdog") continue;
        started.push(job);
        const p = runManagedJob(job, { owner, trigger: "worker", db })
          .then((r) => log(`${new Date().toISOString()} ${job} ${r.status}${r.status === "skipped" ? ` (${r.reason})` : r.status === "failed" ? `: ${r.error}` : ""}`))
          .catch((e) => log(`${new Date().toISOString()} ${job} crashed: ${(e as Error).message}`))
          .finally(() => running.delete(job));
        running.set(job, p);
      }
    } catch (e) {
      log(`${new Date().toISOString()} poll failed: ${(e as Error).message}`);
    } finally {
      polling = false;
    }
    return started;
  }

  if (opts.autoPoll !== false) {
    void poll();
    timer = setInterval(() => void poll(), opts.pollMs ?? 5_000);
  }

  return {
    owner,
    poll,
    inflight: () => [...running.keys()],
    async stop(graceMs = 60_000) {
      stopping = true;
      if (timer) clearInterval(timer);
      await Promise.race([Promise.allSettled([...running.values()]), new Promise((r) => setTimeout(r, graceMs))]);
      return [...running.keys()];
    },
  };
}
