import type { PrismaClient } from "@prisma/client";
import { sellableProductWhere } from "./visibility";

export const MAX_SAVED = 500;

/** Slugs of the products this visitor has saved, newest first. Hidden or unsellable products are left out. */
export async function savedSlugs(db: PrismaClient, visitorId: string | null): Promise<string[]> {
  if (!visitorId) return [];
  const rows = await db.wishlistItem.findMany({
    where: { visitorId, product: sellableProductWhere() },
    select: { product: { select: { slug: true } } },
    orderBy: { createdAt: "desc" },
    take: MAX_SAVED,
  });
  return rows.map((r) => r.product.slug);
}

export type ToggleSaved = { status: "saved" | "removed"; count: number } | { status: "missing" } | { status: "full"; count: number };

/** Saves or unsaves a product by slug. Only sellable products can be saved. */
export async function toggleSavedBySlug(db: PrismaClient, visitorId: string, slug: string): Promise<ToggleSaved> {
  const product = await db.product.findFirst({ where: { slug, ...sellableProductWhere() }, select: { id: true } });
  if (!product) return { status: "missing" };
  const key = { visitorId_productId: { visitorId, productId: product.id } };
  const existing = await db.wishlistItem.findUnique({ where: key, select: { id: true } });
  if (existing) {
    await db.wishlistItem.delete({ where: { id: existing.id } });
    return { status: "removed", count: await db.wishlistItem.count({ where: { visitorId } }) };
  }
  const count = await db.wishlistItem.count({ where: { visitorId } });
  if (count >= MAX_SAVED) return { status: "full", count };
  await db.wishlistItem.create({ data: { visitorId, productId: product.id } });
  return { status: "saved", count: count + 1 };
}
