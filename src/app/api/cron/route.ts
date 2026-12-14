import { NextResponse } from "next/server";
import { JOB_NAMES, type JobName } from "@/lib/automation/cycle";
import { runDueJobs, runManagedJob } from "@/lib/automation/scheduler";
import { newOwnerId } from "@/lib/automation/jobs";
import { cronAuthorised } from "@/lib/security/cron";
import { captureError } from "@/lib/ops/errors";
import { logger } from "@/lib/ops/logger";
import { beat } from "@/lib/ops/heartbeat";

// Serverless hosts stop a request after about 26-30 s (Netlify) or 60-300 s (others), so a cron call only starts work
// it can finish inside that window; interrupted jobs are recovered through their leases on the next call.
// Jobs that can run for minutes (catalogue discovery, stock and price sync, recall feeds) do not fit a short HTTP
// request: on Netlify they were killed mid-run and dead-lettered (Dec 8, and again Dec 13-14 because the host's
// environment did not reveal it was serverless). So /api/cron never runs them unless CRON_LONG_JOBS=on (for a host
// with long requests, such as Cloud Run with a 60-minute timeout). They run in the GitHub Actions "Catalogue import"
// job and in the self-hosted worker (scripts/worker.ts), which do not go through this route.
const LONG_JOBS: readonly JobName[] = ["discover", "sync", "recalls"];
const CRON_BUDGET_MS = Number(process.env.CRON_BUDGET_MS) || (process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.NETLIFY ? 20_000 : 240_000);

export const maxDuration = 300;
export const dynamic = "force-dynamic";

/**
 * Automation trigger for serverless hosts (Netlify Scheduled Functions, Vercel Cron, GitHub Actions, any cron).
 * Requires Authorization: Bearer $CRON_SECRET, where CRON_SECRET is at least 32 characters.
 *   mode=due (default)  run every job that is due, within the time budget. Call this every minute or two.
 *   mode=<job>          run one job now if it is not paused, dead-lettered or already running.
 *   mode=all            run every job once (still skipping any that are locked, paused or dead-lettered).
 * Calls are safe to overlap or repeat: each job is protected by a lease, so a duplicate trigger is skipped.
 * GET is accepted as well as POST because some schedulers can only send GET.
 */
async function handle(req: Request) {
  if (!cronAuthorised(req.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  }
  const mode = new URL(req.url).searchParams.get("mode") ?? "due";
  const owner = newOwnerId("cron");
  await beat("cron", { mode }).catch(() => {}); // "last cron hit" on the dashboard
  try {
    if (mode === "due") {
      const jobs = process.env.CRON_LONG_JOBS === "on" ? JOB_NAMES : JOB_NAMES.filter((j) => !LONG_JOBS.includes(j as JobName));
      const out = await runDueJobs({ owner, trigger: "cron", budgetMs: CRON_BUDGET_MS, jobs: jobs as JobName[] });
      logger.info("cron cycle finished", { mode });
      return NextResponse.json({ ok: true, mode, out });
    }
    const jobs = mode === "all" ? JOB_NAMES : JOB_NAMES.filter((j) => j === mode);
    if (jobs.length === 0) return NextResponse.json({ error: "unknown mode" }, { status: 400 });
    const out = [];
    for (const j of jobs as JobName[]) out.push(await runManagedJob(j, { owner, trigger: "cron", discoverBudgetMs: CRON_BUDGET_MS / jobs.length, syncBudgetMs: CRON_BUDGET_MS / jobs.length }));
    logger.info("cron cycle finished", { mode, jobs: jobs.length });
    return NextResponse.json({ ok: true, mode, out });
  } catch (e) {
    await captureError(e, { source: "cron", mode });
    return NextResponse.json({ error: "cycle failed" }, { status: 500 });
  }
}

export const POST = handle;
export const GET = handle;
