import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { queryProducts, toPrefixTsQuery } from "../storefront/search";
import { sellableProductWhere } from "../storefront/visibility";

const URL = process.env.TEST_DATABASE_URL ?? "postgresql://smash:smash_dev@localhost:5432/smash_market_test?schema=public";
const db = new PrismaClient({ datasources: { db: { url: URL } } });

type Seed = {
  slug: string; title: string; brand?: string | null; description?: string; category?: string | null;
  trendScore?: number; discountPercent?: number; createdAt: string; published?: boolean;
  prices: number[]; listing?: "feedx" | "mock"; listingStatus?: "PUBLISHED" | "EXCLUDED";
};

// Each row exercises one rule. See the expectations below.
const SEED: Seed[] = [
  { slug: "ceramic-mug", title: "Ceramic Coffee Mug 12oz", brand: "Kestrel", description: "Holds twelve ounces of coffee.", category: "tools", trendScore: 1, createdAt: "2026-01-01", prices: [1200], listing: "feedx", listingStatus: "PUBLISHED" },
  { slug: "steel-bottle", title: "Steel Water Bottle", brand: "Brightline", description: "Keeps drinks cold. Pairs with a ceramic lid.", category: "tools", trendScore: 99, discountPercent: 20, createdAt: "2026-01-02", prices: [800], listing: "feedx", listingStatus: "PUBLISHED" },
  { slug: "blue-raz", title: "Pre-Workout Blue Raz", brand: "Forge Labs", description: "Energy powder.", category: "pre-workout", trendScore: 5, createdAt: "2026-01-03", prices: [2999], listing: "feedx", listingStatus: "PUBLISHED" },
  { slug: "creatine", title: "Creatine Monohydrate 300g", brand: "Forge Labs", description: "Unflavoured powder.", category: "supplements", trendScore: 3, discountPercent: 10, createdAt: "2026-01-04", prices: [1999, 4999], listing: "feedx", listingStatus: "PUBLISHED" },
  { slug: "deluxe-mug-unpublished", title: "Unpublished Mug Deluxe", brand: "Kestrel", category: "tools", createdAt: "2026-01-05", published: false, prices: [900], listing: "feedx", listingStatus: "PUBLISHED" },
  { slug: "sandbox-mug", title: "Sandbox Mug", brand: "Sandbox", category: "tools", trendScore: 2, createdAt: "2026-01-06", prices: [700], listing: "mock", listingStatus: "PUBLISHED" },
  { slug: "vitamin-d", title: "Vitamin D3 Drops", brand: "Forge Labs", description: "Daily vitamin.", category: "vitamins-wellness", trendScore: 4, createdAt: "2026-01-07", prices: [1500], listing: "feedx", listingStatus: "PUBLISHED" },
  { slug: "ceramic-travel-mug", title: "Ceramic Travel Mug", brand: "Kestrel", category: "tools", trendScore: 6, discountPercent: 5, createdAt: "2026-01-08", prices: [1000], listing: "feedx", listingStatus: "EXCLUDED" },
  { slug: "gift-card", title: "Gift Card", brand: null, category: null, createdAt: "2026-01-09", prices: [], listing: "feedx", listingStatus: "PUBLISHED" },
];

// Visible in the default (non-production) store: every published product.
// Visible in production: published and with a PUBLISHED listing from a non-MOCK supplier.
const NON_PROD_SLUGS = ["ceramic-mug", "steel-bottle", "blue-raz", "creatine", "sandbox-mug", "vitamin-d", "ceramic-travel-mug", "gift-card"].sort();
const PROD_SLUGS = ["blue-raz", "ceramic-mug", "creatine", "gift-card", "steel-bottle", "vitamin-d"].sort();

beforeAll(async () => {
  await db.$connect();
  await db.$executeRawUnsafe(`TRUNCATE "OrderEvent","SupplierOrder","OrderItem","Order","CartItem","Cart","WishlistItem","Review","SupplierVariant","SupplierListing","Variant","Product","Category","SupplierReliability","Supplier","ControlSettings","AuditLog","Refund","Customer" RESTART IDENTITY CASCADE`);
  await db.supplier.create({ data: { code: "feedx", name: "Live feed", kind: "FEED", connectionStatus: "CONNECTED", enabled: true } });
  await db.supplier.create({ data: { code: "mock", name: "Sandbox", kind: "MOCK", connectionStatus: "CONNECTED", enabled: true } });
  const parent = await db.category.create({ data: { slug: "supplements", name: "Sports Nutrition" } });
  await db.category.create({ data: { slug: "pre-workout", name: "Pre-Workout", parentId: parent.id } });
  await db.category.create({ data: { slug: "vitamins-wellness", name: "Vitamins", parentId: parent.id } });
  await db.category.create({ data: { slug: "tools", name: "Tools" } });
  for (const s of SEED) {
    const category = s.category ? await db.category.findUniqueOrThrow({ where: { slug: s.category } }) : null;
    const supplier = s.listing ? await db.supplier.findUniqueOrThrow({ where: { code: s.listing } }) : null;
    await db.product.create({
      data: {
        slug: s.slug, title: s.title, brand: s.brand ?? null, description: s.description ?? "", dedupeKey: `k-${s.slug}`,
        imageUrls: ["https://img.example.com/x.jpg"], published: s.published ?? true, trendScore: s.trendScore ?? 0,
        discountPercent: s.discountPercent ?? 0, createdAt: new Date(s.createdAt), categoryId: category?.id ?? null,
        variants: { create: s.prices.map((priceCents, i) => ({ sku: `${s.slug}-${i}`, optionLabel: `Option ${i + 1}`, priceCents })) },
        listings: supplier ? { create: { supplierId: supplier.id, externalId: `${s.slug}-ext`, status: s.listingStatus ?? "PUBLISHED" } } : undefined,
      },
    });
  }
});
afterEach(() => { delete process.env.STORE_MODE; });
afterAll(async () => { delete process.env.STORE_MODE; await db.$disconnect(); });

const slugsOf = (r: { items: { slug: string }[] }) => r.items.map((i) => i.slug);

describe("text query parsing", () => {
  it("turns words into prefix terms joined by AND", () => {
    expect(toPrefixTsQuery("  Coffee  Mug! ")).toBe("coffee:* & mug:*");
  });
  it("cannot inject tsquery operators", () => {
    expect(toPrefixTsQuery("a & b | !c (d):*")).toBe("a:* & b:* & c:* & d:*");
  });
  it("caps the number of terms and returns null when nothing searchable is left", () => {
    expect(toPrefixTsQuery("one two three four five six seven eight nine")?.split(" & ")).toHaveLength(8);
    expect(toPrefixTsQuery("!!! ... ---")).toBeNull();
  });
});

describe("full-text search", () => {
  it("ranks a title match above a description-only match, even when the description one has far higher trend", async () => {
    const slugs = slugsOf(await queryProducts({ q: "ceramic", pageSize: 48 }));
    expect(slugs).toEqual(expect.arrayContaining(["ceramic-mug", "ceramic-travel-mug", "steel-bottle"]));
    expect(slugs.indexOf("steel-bottle")).toBeGreaterThan(slugs.indexOf("ceramic-mug"));
    expect(slugs.indexOf("steel-bottle")).toBeGreaterThan(slugs.indexOf("ceramic-travel-mug"));
  });

  it("matches brands and word prefixes, case-insensitively", async () => {
    expect(slugsOf(await queryProducts({ q: "FORGE", pageSize: 48 })).sort()).toEqual(["blue-raz", "creatine", "vitamin-d"]);
    expect(slugsOf(await queryProducts({ q: "creat", pageSize: 48 }))).toEqual(["creatine"]);
  });

  it("matches size and model tokens exactly", async () => {
    expect(slugsOf(await queryProducts({ q: "300g", pageSize: 48 }))).toEqual(["creatine"]);
    expect(slugsOf(await queryProducts({ q: "12oz", pageSize: 48 }))).toEqual(["ceramic-mug"]);
  });

  it("requires every word to match", async () => {
    expect(slugsOf(await queryProducts({ q: "ceramic & mug", pageSize: 48 })).sort()).toEqual(["ceramic-mug", "ceramic-travel-mug"]);
    expect(slugsOf(await queryProducts({ q: "ceramic lid mug", pageSize: 48 }))).toEqual([]);
  });

  it("never returns unpublished products", async () => {
    expect(slugsOf(await queryProducts({ q: "deluxe", pageSize: 48 }))).toEqual([]);
  });

  it("treats operator characters as plain text, so only the words are matched", async () => {
    // Words "ceramic" and "steel" must both match: steel-bottle has "Steel" in its title and "ceramic" in its description.
    expect(slugsOf(await queryProducts({ q: "ceramic:* | !(steel)", pageSize: 48 }))).toEqual(["steel-bottle"]);
  });

  it("returns nothing for a query with no searchable characters, and no filter for a blank one", async () => {
    expect((await queryProducts({ q: "!!! ...", pageSize: 48 })).total).toBe(0);
    expect((await queryProducts({ q: "   ", pageSize: 48 })).total).toBe(NON_PROD_SLUGS.length);
  });

  it("lets an explicit sort win over relevance, with relevance as the tie-break", async () => {
    expect(slugsOf(await queryProducts({ q: "ceramic", sort: "price-asc", pageSize: 48 }))).toEqual(["steel-bottle", "ceramic-travel-mug", "ceramic-mug"]);
  });
});

describe("sort, filters and categories", () => {
  it("sorts newest first, best deals first, and puts a product without variants last on both price sorts", async () => {
    const newest = slugsOf(await queryProducts({ sort: "newest", pageSize: 48 }));
    expect(newest[0]).toBe("gift-card");
    expect(newest[newest.length - 1]).toBe("ceramic-mug");
    expect(slugsOf(await queryProducts({ sort: "discount", pageSize: 48 }))[0]).toBe("steel-bottle");
    expect(slugsOf(await queryProducts({ sort: "price-asc", pageSize: 48 }))).toEqual(
      ["sandbox-mug", "steel-bottle", "ceramic-travel-mug", "ceramic-mug", "vitamin-d", "creatine", "blue-raz", "gift-card"],
    );
    expect(slugsOf(await queryProducts({ sort: "price-desc", pageSize: 48 })).at(-1)).toBe("gift-card");
  });

  it("includes a category's descendants, so the department page shows subcategory products", async () => {
    const slugs = slugsOf(await queryProducts({ category: "supplements", pageSize: 48 })).sort();
    expect(slugs).toEqual(["blue-raz", "creatine", "vitamin-d"]);
  });

  it("lists only a leaf category's own products", async () => {
    expect(slugsOf(await queryProducts({ category: "pre-workout", pageSize: 48 }))).toEqual(["blue-raz"]);
  });

  it("combines a category with a text query", async () => {
    expect(slugsOf(await queryProducts({ category: "supplements", q: "vitamin", pageSize: 48 }))).toEqual(["vitamin-d"]);
  });

  it("matches a price range when any variant is in range, with inclusive bounds", async () => {
    // Creatine has variants at 1999 and 4999 cents.
    expect(slugsOf(await queryProducts({ minPrice: 4999, maxPrice: 4999, pageSize: 48 }))).toContain("creatine");
    expect(slugsOf(await queryProducts({ minPrice: 2000, maxPrice: 4998, pageSize: 48 }))).not.toContain("creatine");
    expect(slugsOf(await queryProducts({ maxPrice: 800, pageSize: 48 })).sort()).toEqual(["sandbox-mug", "steel-bottle"]);
  });

  it("returns an empty result, not an error, for an unknown category", async () => {
    expect(await queryProducts({ category: "no-such-category" })).toMatchObject({ total: 0, items: [], pages: 0 });
  });
});

describe("sellable rule", () => {
  it("default store: every published, sellable-by-listing product, sandbox included, matches sellableProductWhere", async () => {
    const expected = (await db.product.findMany({ where: sellableProductWhere(), select: { slug: true } })).map((p) => p.slug).sort();
    expect(expected).toEqual(NON_PROD_SLUGS);
    expect(slugsOf(await queryProducts({ pageSize: 48 })).sort()).toEqual(NON_PROD_SLUGS);
  });

  it("production store: hides sandbox, excluded-listing and unpublished products, in search as well as browse", async () => {
    process.env.STORE_MODE = "production";
    const expected = (await db.product.findMany({ where: sellableProductWhere(), select: { slug: true } })).map((p) => p.slug).sort();
    expect(expected).toEqual(PROD_SLUGS);
    expect(slugsOf(await queryProducts({ pageSize: 48 })).sort()).toEqual(PROD_SLUGS);
    // "Ceramic Travel Mug" has only an EXCLUDED listing, so it is hidden. The live steel bottle matches via its description.
    expect(slugsOf(await queryProducts({ q: "ceramic", pageSize: 48 })).sort()).toEqual(["ceramic-mug", "steel-bottle"]);
    expect(slugsOf(await queryProducts({ q: "sandbox", pageSize: 48 }))).toEqual([]);
    expect((await queryProducts({ category: "tools", pageSize: 48 })).total).toBe(2);
  });
});

describe("paging and return shape", () => {
  it("keeps the return shape and item fields the shop, home and category pages depend on", async () => {
    const r = await queryProducts({ pageSize: 2, page: 1 });
    expect(Object.keys(r).sort()).toEqual(["items", "page", "pageSize", "pages", "total"]);
    expect(Object.keys(r.items[0]).sort()).toEqual(["brand", "compareAtCents", "id", "image", "priceCents", "rating", "reviewCount", "slug", "title"]);
  });

  it("clamps the page size to 1..48 and defaults to 24", async () => {
    expect((await queryProducts({ pageSize: 500 })).pageSize).toBe(48);
    expect((await queryProducts({ pageSize: 0 })).pageSize).toBe(1);
    expect((await queryProducts({})).pageSize).toBe(24);
  });

  it("pages cover every match exactly once, in a stable order", async () => {
    const seen: string[] = [];
    const first = await queryProducts({ pageSize: 3, page: 1 });
    for (let page = 1; page <= first.pages; page++) seen.push(...slugsOf(await queryProducts({ pageSize: 3, page })));
    expect(first.pages).toBe(Math.ceil(NON_PROD_SLUGS.length / 3));
    expect(seen.sort()).toEqual(NON_PROD_SLUGS);
    expect(seen).toHaveLength(new Set(seen).size);
  });

  it("returns no items past the last page but keeps the true total", async () => {
    // Three products match "ceramic" in the default store, so two pages of two.
    const r = await queryProducts({ q: "ceramic", pageSize: 2, page: 99 });
    expect(r).toMatchObject({ items: [], total: 3, page: 99, pages: 2 });
  });
});
