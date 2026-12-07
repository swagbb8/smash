// Always-on automation worker. Run it on any host that stays up (VPS, Docker, systemd, a spare PC):
//   npm run worker
// It polls the database for due jobs (fulfil, retry, sync, tracking, reprice, discover, watchdog) and runs them
// under leases with retries and backoff. Safe to run more than one copy and safe to kill at any moment: a job whose
// process dies is recovered when its lease expires. SIGTERM/SIGINT stop it cleanly (running jobs finish first).
import { db } from "../src/lib/db";
import { startWorker } from "../src/lib/automation/worker-loop";
import { JOB_POLICIES } from "../src/lib/automation/jobs";
import { JOB_NAMES, type JobName } from "../src/lib/automation/cycle-names";
import { assertSafeEnv } from "../src/lib/ops/env";
import { logger } from "../src/lib/ops/logger";
import { captureError } from "../src/lib/ops/errors";
import { applyStoredIntegrations } from "../src/lib/ops/stored-config";

process.env.SERVICE_NAME ??= "worker";
// Same safety rules as the web app: refuse to run production jobs with unsafe configuration.
assertSafeEnv(process.env);

type Worker = ReturnType<typeof startWorker>;
let worker: Worker | null = null;
let shuttingDown = false;

// The OpsHeartbeat "worker" row is written by the worker loop itself (src/lib/automation/worker-loop.ts).
// This timer only pings the optional external dead-man's switch (HEALTHCHECK_WORKER_URL).
const HEARTBEAT_MS = 30_000;
async function heartbeat() {
  try {
    const url = process.env.HEALTHCHECK_WORKER_URL;
    if (url && /^https:\/\//.test(url)) await fetch(url, { signal: AbortSignal.timeout(5000) }).catch(() => {});
  } catch (e) {
    logger.warn("heartbeat failed", { reason: (e as Error).message });
  }
}
const heartbeatTimer = setInterval(() => void heartbeat(), HEARTBEAT_MS);
process.on("unhandledRejection", (e) => void captureError(e, { source: "worker", kind: "unhandledRejection" }));

// Stored owner settings (Stripe test keys, email provider) are applied before any job runs.
void applyStoredIntegrations()
  .catch((e) => logger.warn("stored integration config not applied", { reason: (e as Error).message }))
  .finally(() => {
    if (shuttingDown) return;
    // WORKER_JOBS=fulfil,retry limits this process to some jobs (e.g. to split jobs across hosts). Default: all.
    const only = (process.env.WORKER_JOBS ?? "").split(",").map((j) => j.trim()).filter((j): j is JobName => (JOB_NAMES as string[]).includes(j));
    worker = startWorker({ pollMs: Number(process.env.WORKER_POLL_MS) || 5_000, jobs: only.length ? only : undefined, log: (m) => logger.info(m) });
    void heartbeat();
    logger.info("SMASH worker started", { owner: worker.owner, schedule: Object.entries(JOB_POLICIES).map(([k, v]) => `${k} every ${v.intervalMs / 60000} min`).join(", ") });
  });

async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(heartbeatTimer);
  logger.info(`${signal} received: finishing running jobs (${worker?.inflight().join(", ") || "none"})`);
  const left = worker ? await worker.stop(Number(process.env.WORKER_SHUTDOWN_GRACE_MS) || 60_000) : [];
  if (left.length) logger.warn(`still running after the grace period: ${left.join(", ")}; their leases will expire and another process will recover them`);
  await db.$disconnect();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
