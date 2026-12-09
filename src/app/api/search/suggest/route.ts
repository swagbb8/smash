import { NextResponse } from "next/server";
import { queryProducts } from "@/lib/storefront/search";

// Search suggestions while typing: the six best matches. Read-only public catalogue data.
export async function GET(req: Request) {
  const q = (new URL(req.url).searchParams.get("q") ?? "").trim().slice(0, 80);
  if (q.length < 2) return NextResponse.json({ items: [], total: 0 });
  const r = await queryProducts({ q, page: 1, pageSize: 6 });
  return NextResponse.json(
    { items: r.items.map((c) => ({ slug: c.slug, title: c.title, image: c.image ?? null, priceCents: c.priceCents })), total: r.total },
    { headers: { "Cache-Control": "private, max-age=60" } },
  );
}
