import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { sellableProductWhere } from "@/lib/storefront/visibility";
import { RECENT_COOKIE, RECENT_MAX_AGE_DAYS, isProductSlug, parseRecent, pushRecent, serializeRecent } from "@/lib/storefront/recent";

/**
 * Records a product view in the sm_recent cookie. Route handlers may set cookies; page renders may not.
 * Only sellable products are recorded, so the cookie cannot be used to store arbitrary text.
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { slug?: unknown } | null;
  const slug = body?.slug;
  if (!isProductSlug(slug)) return NextResponse.json({ ok: false, error: "invalid slug" }, { status: 400 });

  const exists = await db.product.findFirst({ where: { slug, ...sellableProductWhere() }, select: { id: true } });
  if (!exists) return NextResponse.json({ ok: false, error: "not found" }, { status: 404 });

  const current = parseRecent((await cookies()).get(RECENT_COOKIE)?.value);
  const next = pushRecent(current, slug);
  const res = NextResponse.json({ ok: true, count: next.length });
  res.cookies.set(RECENT_COOKIE, serializeRecent(next), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: RECENT_MAX_AGE_DAYS * 86_400,
  });
  return res;
}
