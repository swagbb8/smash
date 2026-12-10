import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { PICKS_PER_DAY, readPicks, sharePicks } from "../storefront/picks";
import { toggleSavedBySlug } from "../storefront/saved";

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "PickList","WishlistItem","SupplierVariant","SupplierListing","Variant","Product","Supplier" RESTART IDENTITY CASCADE`);
});

async function product(slug: string) {
  const s = await db.supplier.upsert({ where: { code: "cj" }, update: {}, create: { code: "cj", name: "CJ", kind: "API", connectionStatus: "CONNECTED", enabled: true } });
  const p = await db.product.create({ data: { slug, title: slug, dedupeKey: slug, published: true } });
  const v = await db.variant.create({ data: { productId: p.id, sku: `S-${slug}`, optionLabel: "Default", priceCents: 1500, available: true } });
  const l = await db.supplierListing.create({ data: { productId: p.id, supplierId: s.id, externalId: `E-${slug}`, status: "PUBLISHED" } });
  await db.supplierVariant.create({ data: { listingId: l.id, variantId: v.id, externalVariantId: `X-${slug}`, costCents: 500, stock: 5 } });
}

describe("share my smashes", () => {
  it("snapshots saved slugs, reuses the link when nothing changed, and reads it back", async () => {
    expect(await sharePicks(db, "v1")).toEqual({ status: "empty" });
    await product("mug"); await product("lamp");
    await toggleSavedBySlug(db, "v1", "mug");
    await toggleSavedBySlug(db, "v1", "lamp");
    const a = await sharePicks(db, "v1");
    if (a.status !== "ok") throw new Error("expected ok");
    expect(a.count).toBe(2);
    expect(a.code).toMatch(/^[a-z0-9]{8}$/);
    expect(await sharePicks(db, "v1")).toEqual(a);
    expect((await readPicks(db, a.code))?.slugs).toEqual(["lamp", "mug"]);
    expect(await readPicks(db, "../../etc")).toBeNull();
    await toggleSavedBySlug(db, "v1", "mug");
    const b = await sharePicks(db, "v1");
    expect(b.status === "ok" && b.code !== a.code).toBe(true);
  });

  it("limits how many links one visitor makes a day", async () => {
    await product("mug");
    await toggleSavedBySlug(db, "v2", "mug");
    await db.pickList.createMany({ data: Array.from({ length: PICKS_PER_DAY }, (_, i) => ({ code: `zz${i}aaaaa`, slugs: [`x${i}`], visitorId: "v2" })) });
    expect(await sharePicks(db, "v2")).toEqual({ status: "limited" });
  });
});
