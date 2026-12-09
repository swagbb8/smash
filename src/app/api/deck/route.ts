import { NextResponse } from "next/server";
import { deckPage, parseDeckMode } from "@/lib/storefront/deck";
import { readRecentSlugs } from "@/lib/storefront/recent-server";
import { STOREFRONT_CATEGORIES } from "@/config/categories";

// More cards for the Smash or Pass deck. Read-only public catalogue data.
export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const page = Number(sp.get("page"));
  if (!Number.isInteger(page) || page < 1) return NextResponse.json({ error: "bad request" }, { status: 400 });
  const mode = parseDeckMode(sp.get("mode"), STOREFRONT_CATEGORIES.map((c) => c.slug));
  const r = await deckPage(page, mode === "for-you" ? await readRecentSlugs() : [], mode);
  return NextResponse.json(r, { headers: { "Cache-Control": "private, max-age=60" } });
}
