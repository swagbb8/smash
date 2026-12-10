import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { ensureVisitorId } from "@/lib/visitor";
import { sharePicks } from "@/lib/storefront/picks";

// Makes a share link for the visitor's smashes.
export async function POST() {
  const r = await sharePicks(db, await ensureVisitorId());
  if (r.status === "empty") return NextResponse.json({ error: "Smash a few things first, then share them." }, { status: 400 });
  if (r.status === "limited") return NextResponse.json({ error: "You've shared a lot today. Try again tomorrow." }, { status: 429 });
  return NextResponse.json({ path: `/picks/${r.code}`, count: r.count });
}
