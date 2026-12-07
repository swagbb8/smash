import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { checkReadiness } from "@/lib/ops/readiness";

export const dynamic = "force-dynamic";

/** Readiness: database reachable, migrations applied, SECRETS_KEY valid, configuration safe. 503 when any check fails. */
export async function GET() {
  const r = await checkReadiness(db);
  return NextResponse.json({ status: r.ready ? "ready" : "not_ready", checks: r.checks }, { status: r.ready ? 200 : 503 });
}
