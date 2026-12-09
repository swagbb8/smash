import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { ensureVisitorId, readVisitorId } from "@/lib/visitor";
import { savedSlugs, toggleSavedBySlug } from "@/lib/storefront/saved";

export const dynamic = "force-dynamic";

export async function GET() {
  const slugs = await savedSlugs(db, await readVisitorId());
  return NextResponse.json({ slugs }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { slug?: unknown } | null;
  const slug = typeof body?.slug === "string" ? body.slug.slice(0, 200) : "";
  if (!slug) return NextResponse.json({ error: "Missing product" }, { status: 400 });
  const r = await toggleSavedBySlug(db, await ensureVisitorId(), slug);
  if (r.status === "missing") return NextResponse.json({ error: "This item can't be saved right now." }, { status: 404 });
  if (r.status === "full") return NextResponse.json({ error: "Your saved list is full. Remove a few items first." }, { status: 409 });
  return NextResponse.json(r);
}
