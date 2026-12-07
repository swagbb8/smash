import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getEmailCredentials } from "@/lib/email/settings";
import { applyBounceEvent, parsePostmarkEvent, verifyPostmarkBasicAuth } from "@/lib/email/webhooks";

/** Postmark bounce/spam-complaint webhook (HTTP basic auth, secret "user:password"). Untested against live Postmark. */
export async function POST(req: Request) {
  const { webhookSecret } = await getEmailCredentials(db).catch(() => ({ webhookSecret: undefined }));
  if (!webhookSecret || !verifyPostmarkBasicAuth(webhookSecret, req.headers.get("authorization")))
    return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  let json: unknown;
  try { json = await req.json(); } catch { return NextResponse.json({ error: "bad json" }, { status: 400 }); }
  const applied = await applyBounceEvent(db, parsePostmarkEvent(json));
  return NextResponse.json({ ok: true, applied });
}
