import type { PrismaClient } from "@prisma/client";
import { DEPARTMENTS } from "./taxonomy";

/** Idempotent: creates or updates every department and subcategory. Safe to run on every deploy and seed. */
export async function seedTaxonomy(db: PrismaClient): Promise<{ departments: number; categories: number }> {
  let categories = 0;
  let order = 0;
  for (const d of DEPARTMENTS) {
    const parent = await db.category.upsert({
      where: { slug: d.slug },
      update: { name: d.name, parentId: null, ingestibleKind: d.kind ?? null, sortOrder: order, blurb: d.blurb },
      create: { slug: d.slug, name: d.name, ingestibleKind: d.kind ?? null, sortOrder: order, blurb: d.blurb },
    });
    categories++;
    order++;
    let childOrder = 0;
    for (const c of d.children ?? []) {
      await db.category.upsert({
        where: { slug: c.slug },
        update: { name: c.name, parentId: parent.id, ingestibleKind: c.kind ?? null, sortOrder: childOrder },
        create: { slug: c.slug, name: c.name, parentId: parent.id, ingestibleKind: c.kind ?? null, sortOrder: childOrder },
      });
      categories++;
      childOrder++;
    }
  }
  return { departments: DEPARTMENTS.length, categories };
}
