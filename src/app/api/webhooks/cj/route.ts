import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { verifyCJSignature, handleCJMessage, type CJMessage } from "@/lib/supplier/cj/webhook";

/** CJ pushes order, logistics, stock and product messages here. Must answer 200 within 3 seconds. */
export async function POST(req: Request) {
  const raw = await req.text();
  const openId = process.env.CJ_OPEN_ID;
  if (!verifyCJSignature(raw, req.headers.get("sign"), openId)) {
    return NextResponse.json({ error: "bad signature" }, { status: 401 });
  }
  let msg: CJMessage;
  try {
    msg = JSON.parse(raw) as CJMessage;
  } catch {
    return NextResponse.json({ error: "bad json" }, { status: 400 });
  }
  if (!msg.messageId || !msg.type) return NextResponse.json({ error: "missing fields" }, { status: 400 });
  const result = await handleCJMessage(db, msg);
  return NextResponse.json({ received: true, status: result.status });
}
