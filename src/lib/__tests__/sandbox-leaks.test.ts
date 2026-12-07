import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { queryProducts } from "../storefront/search";
import { addToCart, getCartLines } from "../storefront/cart";
import { prepareCheckout } from "../payments/checkout";

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "CartItem","Cart","WishlistItem","SupplierVariant","SupplierListing","Variant","Product","Category","Supplier" RESTART IDENTITY CASCADE`);
  delete process.env.STORE_MODE;
});

/** One mock-sourced product and one live-sourced product, both published and in stock. */
async function seed(mockKind: "MOCK" | "API" = "MOCK") {
  const mock = await db.supplier.create({ data: { code: "mock", name: "Sandbox", kind: mockKind, connectionStatus: "CONNECTED", enabled: true } });
  const live = await db.supplier.create({ data: { code: "feedx", name: "Live", kind: "FEED", connectionStatus: "CONNECTED", enabled: true } });
  const cat = await db.category.create({ data: { slug: "gear", name: "Gear" } });
  const mk = async (slug: string, supplierId: string, sku: string) => {
    const p = await db.product.create({ data: { slug, title: `Widget ${slug}`, dedupeKey: `k-${slug}`, published: true, imageUrls: ["https://img.example.com/x.jpg"], categoryId: cat.id } });
    const v = await db.variant.create({ data: { productId: p.id, sku, optionLabel: "Default", priceCents: 2000, available: true } });
    await db.supplierListing.create({ data: { productId: p.id, supplierId, externalId: sku, status: "PUBLISHED" } });
    return { p, v };
  };
  return { mock: await mk("sandbox-widget", mock.id, "SBX-1"), live: await mk("live-widget", live.id, "LIVE-1") };
}

describe("sandbox products never reach a production customer", () => {
  it("hides sandbox products in search, but shows them outside production", async () => {
    await seed();
    expect((await queryProducts({})).items.map((i) => i.slug).sort()).toEqual(["live-widget", "sandbox-widget"]);
    process.env.STORE_MODE = "production";
    expect((await queryProducts({})).items.map((i) => i.slug)).toEqual(["live-widget"]);
  });

  it("also hides them when the sandbox supplier row carries kind API (as the importer creates it)", async () => {
    await seed("API");
    process.env.STORE_MODE = "production";
    expect((await queryProducts({})).items.map((i) => i.slug)).toEqual(["live-widget"]);
    const { sellableProductWhere } = await import("../storefront/visibility");
    expect((await db.product.findMany({ where: sellableProductWhere(), select: { slug: true } })).map((r) => r.slug)).toEqual(["live-widget"]);
  });

  it("refuses to add a sandbox variant to the cart in production", async () => {
    const s = await seed();
    process.env.STORE_MODE = "production";
    await expect(addToCart("cart-1", s.mock.v.id)).rejects.toThrow("unavailable");
    await addToCart("cart-1", s.live.v.id);
    expect((await getCartLines("cart-1")).map((l) => l.slug)).toEqual(["live-widget"]);
  });

  it("drops sandbox lines from an existing cart and refuses them at checkout", async () => {
    const s = await seed();
    await addToCart("cart-2", s.mock.v.id); // added while not in production
    process.env.STORE_MODE = "production";
    expect(await getCartLines("cart-2")).toEqual([]);
    await expect(prepareCheckout(db, [{ variantId: s.mock.v.id, quantity: 1 }])).rejects.toThrow("unavailable");
  });

  it("refuses a sandbox product page lookup by slug in production", async () => {
    await seed();
    process.env.STORE_MODE = "production";
    const { sellableProductWhere } = await import("../storefront/visibility");
    expect(await db.product.findFirst({ where: { slug: "sandbox-widget", ...sellableProductWhere() } })).toBeNull();
    expect(await db.product.findFirst({ where: { slug: "live-widget", ...sellableProductWhere() } })).not.toBeNull();
  });
});
