import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { hasAdminSession } from "@/lib/admin/auth";
import { activitySummary, healthSummary } from "@/lib/automation/dashboard";

export const dynamic = "force-dynamic";

/**
 * Live summary for the Automation page, polled every 15 seconds. Owner session only (the session cookie is scoped
 * to /admin, which is why this lives here and not under /api). Counts, times and event text only: no secrets,
 * no customer addresses or emails, no configuration values.
 */
export async function GET() {
  if (!(await hasAdminSession())) return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  const [activity, health] = await Promise.all([activitySummary(db), healthSummary(db)]);
  return NextResponse.json({ at: new Date().toISOString(), activity, health }, { headers: { "cache-control": "no-store" } });
}
