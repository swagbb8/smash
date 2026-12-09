import { Prisma, type PrismaClient } from "@prisma/client";
import { sellableProductSql } from "../storefront/visibility";
import { KIT_TEMPLATES, MIN_FILLED, type KitSlot, type KitTemplate } from "./templates";

const REBUILD_EVERY_MS = 6 * 3600_000;
/** Kits are for small add-ons: no item over this price, and never furniture or fixtures, whatever the slot. */
export const MAX_KIT_ITEM_CENTS = 8000;
const NEVER_IN_KITS = ["cabinet", "table", "cart", "sofa", "couch", "wardrobe", "shelf", "shelves", "nightstand", "dresser",
  "faucet", "flooring", "tv stand", "entertainment center", "bed frame", "island", "workbench", "storage box", "trolley"];

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A Postgres regex matching any phrase as whole words (\m and \M are word boundaries). */
const phrasePattern = (phrases: string[]) => `\\m(${phrases.map((p) => escapeRegex(p.trim())).join("|")})\\M`;

/**
 * The best product for a slot: sellable, not a food or drink, in one of the kit's departments, with a photo and an
 * available variant, and a title matching a phrase as whole words. Real-supplier products come before sandbox ones, then the most popular. Products already used are skipped.
 */
async function pickForSlot(db: PrismaClient, slot: KitSlot, departments: string[], used: string[]): Promise<string | null> {
  const exclude = slot.exclude?.length ? Prisma.sql`AND NOT (p."title" ~* ${phrasePattern(slot.exclude)})` : Prisma.empty;
  const notUsed = used.length ? Prisma.sql`AND NOT (p."id" IN (${Prisma.join(used)}))` : Prisma.empty;
  const rows = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT p."id" FROM "Product" p
    WHERE ${sellableProductSql()}
      AND p."ingestibleKind" IS NULL
      AND p."imageUrls"[1] LIKE 'https://%'
      AND EXISTS (SELECT 1 FROM "Variant" v WHERE v."productId" = p."id" AND v."available" AND v."priceCents" <= ${MAX_KIT_ITEM_CENTS})
      AND NOT (p."title" ~* ${phrasePattern(NEVER_IN_KITS)})
      AND p."categoryId" IN (
        WITH RECURSIVE tree(id) AS (
          SELECT c."id" FROM "Category" c WHERE c."slug" IN (${Prisma.join(departments)})
          UNION SELECT ch."id" FROM "Category" ch JOIN tree t ON ch."parentId" = t.id
        ) SELECT id FROM tree)
      AND p."title" ~* ${phrasePattern(slot.phrases)}
      ${exclude}
      ${notUsed}
    ORDER BY EXISTS (
        SELECT 1 FROM "SupplierListing" sl JOIN "Supplier" s ON s."id" = sl."supplierId"
        WHERE sl."productId" = p."id" AND sl."status" = 'PUBLISHED' AND s."kind" <> 'MOCK' AND s."code" <> 'mock'
      ) DESC, p."trendScore" DESC, p."createdAt" DESC, p."id"
    LIMIT 1`);
  return rows[0]?.id ?? null;
}

export interface KitBuildReport {
  key: string;
  filled: number;
  slots: number;
  published: boolean;
}

/** Fills one template from the catalogue. Pure selection; nothing is written. */
export async function fillTemplate(db: PrismaClient, t: KitTemplate, used: string[]) {
  const picks: { productId: string; role: string }[] = [];
  for (const slot of t.slots) {
    const id = await pickForSlot(db, slot, t.departments, [...used, ...picks.map((p) => p.productId)]);
    if (id) picks.push({ productId: id, role: slot.role });
  }
  return picks;
}

/**
 * Rebuilds every template kit from the current catalogue, at most every six hours unless forced. A kit is published
 * only when MIN_FILLED slots are filled; each product appears in one kit at most, so kits stay varied. Kits the owner
 * hid stay hidden. Hand-made kits (no templateKey) are never touched.
 */
export async function rebuildKits(db: PrismaClient, opts: { force?: boolean; now?: Date } = {}): Promise<{ skipped?: string; kits?: KitBuildReport[] }> {
  const now = opts.now ?? new Date();
  if (!opts.force) {
    const last = await db.kit.aggregate({ _max: { builtAt: true }, where: { templateKey: { not: null } } });
    const at = last._max.builtAt;
    if (at && now.getTime() - at.getTime() < REBUILD_EVERY_MS) return { skipped: "kits were rebuilt less than six hours ago" };
  }
  const used: string[] = [];
  const kits: KitBuildReport[] = [];
  for (const [i, t] of KIT_TEMPLATES.entries()) {
    const picks = await fillTemplate(db, t, used);
    const published = picks.length >= MIN_FILLED;
    if (published) used.push(...picks.map((p) => p.productId)); // an unpublished kit does not reserve its products
    const data = { title: t.title, description: t.description, sortOrder: i, published, builtAt: now };
    const kit = await db.kit.upsert({ where: { templateKey: t.key }, create: { ...data, slug: t.key, templateKey: t.key }, update: data });
    await db.$transaction([
      db.kitItem.deleteMany({ where: { kitId: kit.id } }),
      db.kitItem.createMany({ data: picks.map((p, position) => ({ kitId: kit.id, productId: p.productId, role: p.role, position })) }),
    ]);
    kits.push({ key: t.key, filled: picks.length, slots: t.slots.length, published });
  }
  return { kits };
}
