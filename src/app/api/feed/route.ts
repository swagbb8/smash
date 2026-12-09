import { NextResponse } from "next/server";
import { feedPage, isFeed } from "@/lib/storefront/home-feed";
import { readRecentSlugs } from "@/lib/storefront/recent-server";

// Next pages of the home feed for the "keep scrolling" grid. Read-only, public catalogue data only.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const feed = url.searchParams.get("feed");
  const page = Number(url.searchParams.get("page"));
  if (!isFeed(feed) || !Number.isInteger(page) || page < 2) return NextResponse.json({ error: "bad request" }, { status: 400 });
  const recent = feed === "for-you" ? await readRecentSlugs() : [];
  const r = await feedPage(feed, page, recent);
  return NextResponse.json(r, { headers: { "Cache-Control": "private, max-age=60" } });
}
