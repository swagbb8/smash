import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { db } from "@/lib/db";
import { ensureVisitorId } from "@/lib/visitor";
import { clientIp } from "@/lib/security/request";
import { spinToday } from "@/lib/promotions/spin";

// Today's spin. The server picks the prize; the page only animates the wheel to it.
export async function POST() {
  const id = await ensureVisitorId();
  const h = await headers();
  const r = await spinToday(db, id, clientIp(h) ?? "");
  if (r.status === "limited") return NextResponse.json({ status: "limited" }, { status: 429 });
  return NextResponse.json({ status: r.status, percent: r.percent, code: r.code, expiresAt: r.expiresAt.toISOString() });
}
