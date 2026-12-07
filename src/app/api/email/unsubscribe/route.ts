import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { suppress, verifyUnsubscribeToken } from "@/lib/email/suppression";

/** RFC 8058 one-click unsubscribe target (List-Unsubscribe-Post). The signed link carries the address. */
export async function POST(req: Request) {
  const u = new URL(req.url);
  const e = u.searchParams.get("e") ?? "";
  const t = u.searchParams.get("t") ?? "";
  if (!e || !verifyUnsubscribeToken(e, t)) return NextResponse.json({ error: "invalid link" }, { status: 400 });
  await suppress(db, e, "UNSUBSCRIBE", "one-click");
  return NextResponse.json({ ok: true });
}
