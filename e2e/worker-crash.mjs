// Real process crash test: start `npm run worker`, kill -9 it while a job is running, start a second worker,
// and check that the second one marks the dead run ABANDONED within the lease time and then runs the job itself.
// Uses the dev database from DATABASE_URL (only the watchdog job, which never contacts suppliers or spends money).
// The job is held "mid-job" by locking a table it needs (RateWindow) until the first worker has been killed.
import { spawn } from "node:child_process";
import { PrismaClient } from "@prisma/client";

const LEASE_MS = 6000;
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"} ${name} ${detail}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const db = new PrismaClient();
const env = { ...process.env, AUTOMATION_LEASE_MS: String(LEASE_MS), WORKER_POLL_MS: "1000", WORKER_JOBS: "watchdog" };
const children = [];

// w1 is started exactly as the owner would (`npm run worker`). w2 runs the same script through tsx directly so
// SIGTERM reaches the worker without npm in between, and its exit code can be checked.
function startWorker(tag, viaNpm = true) {
  const [cmd, args] = viaNpm ? ["npm", ["run", "worker"]] : ["node_modules/.bin/tsx", ["scripts/worker.ts"]];
  const child = spawn(cmd, args, { env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  child.log = "";
  child.stdout.on("data", (d) => { child.log += d; });
  child.stderr.on("data", (d) => { child.log += d; });
  child.exited = new Promise((r) => child.on("exit", (code, signal) => r({ code, signal })));
  child.tag = tag;
  children.push(child);
  return child;
}
async function until(fn, ms, step = 250) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return null; await sleep(step); }
}

let release;
const lockHeld = new Promise((r) => { release = r; });
let lockTx;
try {
  await db.jobState.upsert({ where: { job: "watchdog" }, update: { paused: false, deadLetteredAt: null, consecutiveFailures: 0, nextRunAt: null, leaseOwner: null, leaseExpiresAt: null, currentRunId: null }, create: { job: "watchdog" } });
  const before = new Date();
  // Hold the table lock in an open transaction: the watchdog blocks on it after taking its lease.
  let locked;
  const lockReady = new Promise((r) => { locked = r; });
  lockTx = db.$transaction(async (tx) => { await tx.$executeRawUnsafe('LOCK TABLE "RateWindow" IN ACCESS EXCLUSIVE MODE'); locked(); await lockHeld; }, { timeout: 180_000, maxWait: 10_000 });
  await lockReady;

  const w1 = startWorker("w1");
  const run1 = await until(() => db.jobRun.findFirst({ where: { job: "watchdog", status: "RUNNING", startedAt: { gte: before }, owner: { startsWith: "worker:" } } }), 90_000);
  check("first worker took the lease and is mid-job", !!run1, run1 ? run1.owner : w1.log.slice(-400));
  if (!run1) throw new Error("worker 1 never started the job");
  const st1 = await db.jobState.findUnique({ where: { job: "watchdog" } });
  await sleep(LEASE_MS); // longer than one lease: only the heartbeat keeps it alive
  const st1b = await db.jobState.findUnique({ where: { job: "watchdog" } });
  check("heartbeat renews the lease while the job runs", st1b.leaseOwner === run1.owner && st1b.leaseExpiresAt > st1.leaseExpiresAt);

  process.kill(-w1.pid, "SIGKILL");
  const killedAt = Date.now();
  const ex1 = await w1.exited;
  check("first worker killed with SIGKILL", ex1.signal === "SIGKILL" || ex1.code !== 0, JSON.stringify(ex1));
  release(); await lockTx.catch(() => {});

  const held = await db.jobState.findUnique({ where: { job: "watchdog" } });
  check("dead worker's lease is still in place right after the kill", held.leaseOwner === run1.owner);

  const w2 = startWorker("w2", false);
  const abandoned = await until(() => db.jobRun.findFirst({ where: { id: run1.id, status: "ABANDONED" } }), 60_000);
  check("second worker marks the dead run ABANDONED", !!abandoned, abandoned ? abandoned.error : w2.log.slice(-400));
  if (abandoned) {
    const sinceBeat = abandoned.finishedAt.getTime() - held.heartbeatAt.getTime();
    // The lease expires LEASE_MS after the last heartbeat; recovery happens on the next poll or at startup.
    check(`recovered within lease time (+ worker start-up): ${Math.round(sinceBeat / 100) / 10}s after the last heartbeat, ${Math.round((abandoned.finishedAt.getTime() - killedAt) / 100) / 10}s after the kill`, sinceBeat >= LEASE_MS - 500 && sinceBeat <= LEASE_MS + 20_000);
  }
  const alert = await db.automationAlert.findFirst({ where: { dedupeKey: "lease.recovered:watchdog" }, orderBy: { createdAt: "desc" } });
  check("a lease-recovered alert was raised", !!alert && alert.createdAt.getTime() >= killedAt);

  // The crash counted as one failure, so the job waits out a short backoff; make it due now to see the takeover.
  await db.jobState.update({ where: { job: "watchdog" }, data: { nextRunAt: new Date() } });
  const run2 = await until(() => db.jobRun.findFirst({ where: { job: "watchdog", status: "SUCCEEDED", startedAt: { gte: new Date(killedAt) } } }), 60_000);
  check("second worker runs the job to success", !!run2 && run2.owner !== run1.owner, run2 ? run2.owner : w2.log.slice(-400));
  const hb = await db.opsHeartbeat.findUnique({ where: { name: "worker" } });
  check("second worker writes its OpsHeartbeat row", !!hb && hb.beatAt.getTime() >= killedAt && hb.meta?.owner !== run1.owner);

  process.kill(w2.pid, "SIGTERM");
  const ex2 = await Promise.race([w2.exited, sleep(30_000).then(() => null)]);
  check("second worker stops cleanly on SIGTERM", !!ex2 && ex2.code === 0 && w2.log.includes("SIGTERM received"), JSON.stringify(ex2));
} catch (e) {
  check("crash test ran", false, e.message);
} finally {
  release?.();
  await lockTx?.catch(() => {});
  for (const c of children) { try { process.kill(-c.pid, "SIGKILL"); } catch { /* already gone */ } }
  await db.$disconnect();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
}
