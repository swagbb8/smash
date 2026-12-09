import type { PrismaClient } from "@prisma/client";
import { sellableProductWhere } from "../storefront/visibility";
import { MIN_FILLED } from "./templates";

export interface KitItemView {
  productId: string;
  slug: string;
  title: string;
  role: string;
  image?: string;
  /** Available variants, cheapest first. The first one is what "add the kit" picks unless the shopper chooses. */
  variants: { id: string; label: string; priceCents: number }[];
}

export interface KitView {
  slug: string;
  title: string;
  description: string;
  items: KitItemView[];
  /** Sum of each item's cheapest available variant. */
  totalCents: number;
}

/** Kits as shoppers see them: published, not hidden, items still sellable and in stock, at least MIN_FILLED items. */
export async function storefrontKits(db: PrismaClient, opts: { slug?: string; take?: number } = {}): Promise<KitView[]> {
  const rows = await db.kit.findMany({
    where: { published: true, hiddenByOwner: false, ...(opts.slug ? { slug: opts.slug } : {}) },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    take: opts.take,
    include: {
      items: {
        where: { product: sellableProductWhere() },
        orderBy: { position: "asc" },
        include: {
          product: {
            select: {
              id: true, slug: true, title: true, imageUrls: true,
              variants: { where: { available: true }, select: { id: true, optionLabel: true, priceCents: true }, orderBy: [{ priceCents: "asc" }, { id: "asc" }] },
            },
          },
        },
      },
    },
  });
  const out: KitView[] = [];
  for (const k of rows) {
    const items: KitItemView[] = k.items
      .filter((i) => i.product.variants.length > 0)
      .map((i) => ({
        productId: i.product.id,
        slug: i.product.slug,
        title: i.product.title,
        role: i.role,
        image: i.product.imageUrls[0],
        variants: i.product.variants.map((v) => ({ id: v.id, label: v.optionLabel, priceCents: v.priceCents })),
      }));
    if (items.length < MIN_FILLED) continue;
    out.push({ slug: k.slug, title: k.title, description: k.description, items, totalCents: items.reduce((s, i) => s + i.variants[0].priceCents, 0) });
  }
  return out;
}

/**
 * The variants to add for a kit: the shopper's choice per item when it is one of that item's available variants,
 * otherwise the cheapest. Anything else in the form is ignored.
 */
export function chosenVariants(kit: KitView, choice: (productId: string) => string | null): string[] {
  return kit.items.map((i) => {
    const picked = choice(i.productId);
    return picked && i.variants.some((v) => v.id === picked) ? picked : i.variants[0].id;
  });
}
