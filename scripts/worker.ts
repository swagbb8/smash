// Long-running background worker. Start it on any always-on host (VPS, container or Netlify-compatible
// scheduler). It keeps the business running with the owner's browser closed.
//   npx tsx scripts/worker.ts
// Stops cleanly on SIGINT/SIGTERM. Each job waits for the previous run of the same job to finish.
import { runJob, type JobName } from "../src/lib/automation/cycle";
import { db } from "../src/lib/db";

const SCHEDULE: Record<JobName, number> = {
  fulfil: 2 * 60_000,
  sync: 15 * 60_000,
  reprice: 60 * 60_000,
  tracking: 30 * 60_000,
  retry: 2 * 60_000,
  discover: 6 * 60 * 60_000,
  recalls: 6 * 60 * 60_000,
};

const running = new Set<JobName>();
let stopping = false;
const timers: NodeJS.Timeout[] = [];

async function tick(job: JobName) {
  if (stopping || running.has(job)) return;
  running.add(job);
  try {
    const r = await runJob(job);
    console.log(new Date().toISOString(), job, JSON.stringify(r).slice(0, 300));
  } catch (e) {
    console.error(new Date().toISOString(), job, "failed:", (e as Error).message);
  } finally {
    running.delete(job);
  }
}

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
console.log("SMASH worker started", Object.entries(SCHEDULE).map(([k, v]) => `${k} every ${v / 60000} min`).join(", "));
