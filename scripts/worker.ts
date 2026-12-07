// Always-on automation worker. Run it on any host that stays up (VPS, Docker, systemd, a spare PC):
//   npm run worker
// It polls the database for due jobs (fulfil, retry, sync, tracking, reprice, discover, watchdog) and runs them
// under leases with retries and backoff. Safe to run more than one copy and safe to kill at any moment: a job whose
// process dies is recovered when its lease expires. SIGTERM/SIGINT stop it cleanly (running jobs finish first).
import { db } from "../src/lib/db";
import { startWorker } from "../src/lib/automation/worker-loop";
import { JOB_POLICIES } from "../src/lib/automation/jobs";

const worker = startWorker({ pollMs: Number(process.env.WORKER_POLL_MS) || 5_000, log: (m) => console.log(m) });

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received: finishing running jobs (${worker.inflight().join(", ") || "none"})`);
  const left = await worker.stop(Number(process.env.WORKER_SHUTDOWN_GRACE_MS) || 60_000);
  if (left.length) console.log(`still running after the grace period: ${left.join(", ")}; their leases will expire and another process will recover them`);
  await db.$disconnect();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
console.log("SMASH worker started", worker.owner, Object.entries(JOB_POLICIES).map(([k, v]) => `${k} every ${v.intervalMs / 60000} min`).join(", "));
