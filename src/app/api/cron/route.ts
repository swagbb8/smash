import { NextResponse } from "next/server";
import { runJob, JOB_NAMES } from "@/lib/automation/cycle";

export const maxDuration = 300;

/**
 * Automation cycle, called by a scheduler (Netlify Scheduled Functions, cron, or Vercel Cron) with
 * Authorization: Bearer $CRON_SECRET. Each step is isolated; a failing supplier never blocks others.
 * Mode "discover" imports new products, "sync" refreshes stock/prices, "fulfil" submits paid orders,
 * "tracking" pulls shipment updates. Default runs everything in order.
 */
export async function POST(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  }
  const mode = new URL(req.url).searchParams.get("mode") ?? "all";
  const jobs = mode === "all" ? JOB_NAMES : JOB_NAMES.filter((j) => j === mode);
  if (jobs.length === 0) return NextResponse.json({ error: "unknown mode" }, { status: 400 });
  const out = [];
  for (const j of jobs) out.push(await runJob(j, { discoverBudgetMs: 240_000 }));
  return NextResponse.json({ ok: true, mode, out });
}
