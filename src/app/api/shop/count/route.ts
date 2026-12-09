import { NextResponse } from "next/server";
import { queryProducts } from "@/lib/storefront/search";
import { readShopParams, toCents } from "@/lib/storefront/shop-params";

// Live "Show N results" count for the shop filter sheet. Read-only public catalogue data.
export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const p = readShopParams((k) => sp.get(k));
  const r = await queryProducts({ q: p.q, category: p.category, minPrice: toCents(p.min), maxPrice: toCents(p.max), sort: p.sort, page: 1, pageSize: 1 });
  return NextResponse.json({ total: r.total }, { headers: { "Cache-Control": "private, max-age=30" } });
}
