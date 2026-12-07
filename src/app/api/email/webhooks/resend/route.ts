import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getEmailCredentials } from "@/lib/email/settings";
import { applyBounceEvent, parseResendEvent, verifyResendSignature } from "@/lib/email/webhooks";

/** Resend bounce/complaint webhook (Svix-signed). Untested against live Resend. Set the webhook secret in Admin > Email. */
export async function POST(req: Request) {
  const body = await req.text();
  const { webhookSecret } = await getEmailCredentials(db).catch(() => ({ webhookSecret: undefined }));
  if (!webhookSecret || !verifyResendSignature(webhookSecret, { id: req.headers.get("svix-id"), timestamp: req.headers.get("svix-timestamp"), signature: req.headers.get("svix-signature") }, body))
    return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  let json: unknown;
  try { json = JSON.parse(body); } catch { return NextResponse.json({ error: "bad json" }, { status: 400 }); }
  const applied = await applyBounceEvent(db, parseResendEvent(json));
  return NextResponse.json({ ok: true, applied });
}
