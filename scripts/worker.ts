// Long-running background worker. Start it on any always-on host (VPS, container or Netlify-compatible
// scheduler). It keeps the business running with the owner's browser closed.
//   npx tsx scripts/worker.ts
// Stops cleanly on SIGINT/SIGTERM. Each job waits for the previous run of the same job to finish.
import { runJob, type JobName } from "../src/lib/automation/cycle";
import { db } from "../src/lib/db";
import { assertSafeEnv } from "../src/lib/ops/env";
import { logger } from "../src/lib/ops/logger";
import { captureError } from "../src/lib/ops/errors";
import { beat } from "../src/lib/ops/heartbeat";
import { applyStoredIntegrations } from "../src/lib/ops/stored-config";

process.env.SERVICE_NAME ??= "worker";
// Same safety rules as the web app: refuse to run production jobs with unsafe configuration.
assertSafeEnv(process.env);

const SCHEDULE: Record<JobName, number> = {
  fulfil: 2 * 60_000,
  sync: 15 * 60_000,
  reprice: 60 * 60_000,
  tracking: 30 * 60_000,
  retry: 2 * 60_000,
  discover: 6 * 60 * 60_000,
};

const running = new Set<JobName>();
let stopping = false;
const timers: NodeJS.Timeout[] = [];

async function tick(job: JobName) {
  if (stopping || running.has(job)) return;
  running.add(job);
  try {
    const r = await runJob(job);
    logger.info(`job ${job} finished`, { job, result: JSON.stringify(r).slice(0, 300) });
  } catch (e) {
    await captureError(e, { source: "worker", job });
  } finally {
    running.delete(job);
  }
}

const HEARTBEAT_MS = 30_000;
async function heartbeat() {
  try {
    await beat("worker", { pid: process.pid, running: [...running] });
    // Optional dead-man's switch: an external monitor (healthchecks.io etc.) alerts if these pings stop.
    const url = process.env.HEALTHCHECK_WORKER_URL;
    if (url && /^https:\/\//.test(url)) await fetch(url, { signal: AbortSignal.timeout(5000) }).catch(() => {});
  } catch (e) {
    logger.warn("heartbeat failed", { reason: (e as Error).message });
  }
}
void applyStoredIntegrations().catch((e) => logger.warn("stored integration config not applied", { reason: (e as Error).message })).finally(() => {
  void heartbeat();
  timers.push(setInterval(() => void heartbeat(), HEARTBEAT_MS));
});
process.on("unhandledRejection", (e) => void captureError(e, { source: "worker", kind: "unhandledRejection" }));

for (const job of Object.keys(SCHEDULE) as JobName[]) {
  void tick(job);
  timers.push(setInterval(() => void tick(job), SCHEDULE[job]));
}

async function shutdown() {
  stopping = true;
  timers.forEach(clearInterval);
  const started = Date.now();
  while (running.size > 0 && Date.now() - started < 60_000) await new Promise((r) => setTimeout(r, 500));
  await db.$disconnect();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
logger.info("SMASH worker started", { schedule: Object.fromEntries(Object.entries(SCHEDULE).map(([k, v]) => [k, `${v / 60000} min`])) });
