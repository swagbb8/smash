import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/**
 * Liveness: the process is up and can answer HTTP. Deliberately does not touch the database, so a database
 * outage never causes the platform to restart a healthy web process. Use /api/ready for dependencies.
 */
export function GET() {
  return NextResponse.json({ status: "ok", time: new Date().toISOString(), uptimeSeconds: Math.round(process.uptime()), version: process.env.COMMIT_SHA ?? process.env.npm_package_version ?? "dev" });
}

export function HEAD() {
  return new Response(null, { status: 200 });
}
