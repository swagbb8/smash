import { NextResponse } from "next/server";
import { deckPage } from "@/lib/storefront/deck";
import { readRecentSlugs } from "@/lib/storefront/recent-server";

// More cards for the Smash or Pass deck. Read-only public catalogue data.
export async function GET(req: Request) {
  const page = Number(new URL(req.url).searchParams.get("page"));
  if (!Number.isInteger(page) || page < 1) return NextResponse.json({ error: "bad request" }, { status: 400 });
  const r = await deckPage(page, await readRecentSlugs());
  return NextResponse.json(r, { headers: { "Cache-Control": "private, max-age=60" } });
}
