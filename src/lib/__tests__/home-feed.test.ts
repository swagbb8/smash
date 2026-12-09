import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { forYouCards } from "../storefront/for-you";
import { feedPage } from "../storefront/home-feed";

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "KitItem","Kit","CartItem","Cart","SupplierVariant","SupplierListing","Variant","Product","Category","Supplier" RESTART IDENTITY CASCADE`);
  delete process.env.STORE_MODE;
});

async function seed() {
  const s = await db.supplier.create({ data: { code: "cj", name: "CJ", kind: "API", connectionStatus: "CONNECTED", enabled: true } });
  const depts: Record<string, string> = {};
  for (const slug of ["pets", "home", "beauty"]) depts[slug] = (await db.category.create({ data: { slug, name: slug } })).id;
  let n = 0;
  const mk = async (dept: string, trend: number, price = 1500, compareAt: number | null = null) => {
    n++;
    const p = await db.product.create({ data: { slug: `${dept}-${n}`, title: `${dept} item ${n}`, dedupeKey: `k${n}`, published: true, trendScore: trend, categoryId: depts[dept], imageUrls: [`https://img.example.com/${n}.jpg`] } });
    await db.variant.create({ data: { productId: p.id, sku: `S${n}`, optionLabel: "Default", priceCents: price, compareAtCents: compareAt, available: true } });
    await db.supplierListing.create({ data: { productId: p.id, supplierId: s.id, externalId: `E${n}`, status: "PUBLISHED" } });
    return p.slug;
  };
  const pets = [await mk("pets", 9), await mk("pets", 8), await mk("pets", 7)];
  const home = [await mk("home", 99), await mk("home", 98), await mk("home", 97, 1500, 2000)];
  const beauty = [await mk("beauty", 50), await mk("beauty", 49)];
  return { pets, home, beauty };
}

describe("home feed", () => {
  it("mixes departments instead of showing the most popular department first", async () => {
    await seed();
    const cards = await forYouCards([], 3);
    expect(new Set(cards.map((c) => c.slug.split("-")[0])).size).toBe(3);
  });

  it("leans toward the departments the shopper viewed, without repeating what they viewed", async () => {
    const s = await seed();
    const cards = await forYouCards([s.pets[0]], 4);
    const slugs = cards.map((c) => c.slug);
    expect(slugs).not.toContain(s.pets[0]);
    expect(slugs[0]).toBe(s.pets[1]); // preferred department leads
    expect(slugs.filter((x) => x.startsWith("pets")).length).toBeGreaterThanOrEqual(2);
  });

  it("only lists real markdowns as deals and pages the other feeds", async () => {
    const s = await seed();
    expect((await feedPage("deals", 1, [])).items.map((c) => c.slug)).toEqual([s.home[2]]);
    const pop = await feedPage("popular", 1, []);
    expect(pop.items[0].slug).toBe(s.home[0]);
    expect(pop.done).toBe(true);
    expect((await feedPage("under-25", 1, [])).items).toHaveLength(8);
  });
});
