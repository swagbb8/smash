import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { sellableProductSql } from "./visibility";
import { cardsForSlugs, type StorefrontCard } from "./recommendations";

const TREE = Prisma.sql`WITH RECURSIVE tree(id, root) AS (
  SELECT c."id", c."slug" FROM "Category" c WHERE c."parentId" IS NULL
  UNION SELECT ch."id", t.root FROM "Category" ch JOIN tree t ON ch."parentId" = t.id
)`;

// Real-supplier products before sandbox ones (the sandbox row may carry kind API, so its code is checked too).
const REAL_FIRST = Prisma.sql`EXISTS (
  SELECT 1 FROM "SupplierListing" sl JOIN "Supplier" s ON s."id" = sl."supplierId"
  WHERE sl."productId" = p."id" AND sl."status" = 'PUBLISHED' AND s."kind" <> 'MOCK' AND s."code" <> 'mock'
) DESC`;

/**
 * "For you": products from the departments of what the shopper looked at recently (most popular first), then a
 * mix across every department so the grid is varied rather than twenty of one thing. With no history it is the mix.
 */
export async function forYouCards(recentSlugs: string[], limit: number): Promise<StorefrontCard[]> {
  const exclude = recentSlugs.length ? Prisma.sql`AND NOT (p."slug" IN (${Prisma.join(recentSlugs)}))` : Prisma.empty;
  const base = Prisma.sql`${sellableProductSql()} AND p."imageUrls"[1] LIKE 'https://%' ${exclude}`;

  let preferred: string[] = [];
  if (recentSlugs.length) {
    const rows = await db.$queryRaw<{ slug: string }[]>(Prisma.sql`${TREE}
      SELECT p."slug" FROM "Product" p JOIN tree t ON t.id = p."categoryId"
      WHERE ${base} AND t.root IN (
        SELECT t2.root FROM "Product" rp JOIN tree t2 ON t2.id = rp."categoryId" WHERE rp."slug" IN (${Prisma.join(recentSlugs)})
      )
      ORDER BY ${REAL_FIRST}, p."trendScore" DESC, p."createdAt" DESC, p."id"
      LIMIT ${Math.ceil(limit / 2)}`);
    preferred = rows.map((r) => r.slug);
  }

  const notPreferred = preferred.length ? Prisma.sql`AND NOT (p."slug" IN (${Prisma.join(preferred)}))` : Prisma.empty;
  const mix = await db.$queryRaw<{ slug: string }[]>(Prisma.sql`${TREE},
    ranked AS (
      SELECT p."slug", t.root, ROW_NUMBER() OVER (PARTITION BY t.root ORDER BY ${REAL_FIRST}, p."trendScore" DESC, p."createdAt" DESC, p."id") AS rn
      FROM "Product" p JOIN tree t ON t.id = p."categoryId"
      WHERE ${base} ${notPreferred}
    )
    SELECT "slug" FROM ranked ORDER BY rn, md5(root || to_char(now(), 'YYYYMMDD')) LIMIT ${limit - preferred.length}`);

  // Interleave so the shopper's departments and the wider mix alternate down the grid.
  const order: string[] = [];
  const rest = mix.map((r) => r.slug);
  for (let i = 0; order.length < preferred.length + rest.length; i++) {
    if (i < preferred.length) order.push(preferred[i]);
    if (i < rest.length) order.push(rest[i]);
  }
  return cardsForSlugs(db, order);
}
