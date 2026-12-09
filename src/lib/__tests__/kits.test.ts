import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { rebuildKits } from "../kits/builder";
import { chosenVariants, storefrontKits } from "../kits/queries";
import { KIT_TEMPLATES } from "../kits/templates";

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "KitItem","Kit","CartItem","Cart","SupplierVariant","SupplierListing","Variant","Product","Category","Supplier" RESTART IDENTITY CASCADE`);
  delete process.env.STORE_MODE;
  categories.clear();
});

let n = 0;
const categories = new Map<string, string>();
async function category(slug: string) {
  if (!categories.has(slug)) categories.set(slug, (await db.category.create({ data: { slug, name: slug } })).id);
  return categories.get(slug)!;
}

async function product(title: string, opts: { supplierId: string; price?: number; available?: boolean; image?: string; trend?: number; ingestible?: string; variants?: [string, number][]; dept?: string }) {
  n++;
  const p = await db.product.create({ data: {
    categoryId: await category(opts.dept ?? "fitness-equipment"),
    slug: `p-${n}`, title, dedupeKey: `k-${n}`, published: true, trendScore: opts.trend ?? 0,
    imageUrls: opts.image === undefined ? [`https://img.example.com/${n}.jpg`] : opts.image ? [opts.image] : [],
    ingestibleKind: opts.ingestible ?? null,
  } });
  const vs = opts.variants ?? [["Default", opts.price ?? 1000]];
  const created = [];
  for (const [i, [label, price]] of vs.entries()) {
    created.push(await db.variant.create({ data: { productId: p.id, sku: `SKU-${n}-${i}`, optionLabel: label, priceCents: price, available: opts.available ?? true } }));
  }
  await db.supplierListing.create({ data: { productId: p.id, supplierId: opts.supplierId, externalId: `E-${n}`, status: "PUBLISHED" } });
  return { p, variants: created };
}

async function suppliers() {
  const live = await db.supplier.create({ data: { code: "cj", name: "CJ", kind: "API", connectionStatus: "CONNECTED", enabled: true } });
  const mock = await db.supplier.create({ data: { code: "mock", name: "Sandbox", kind: "API", connectionStatus: "CONNECTED", enabled: true } });
  return { live: live.id, mock: mock.id };
}

const gym = KIT_TEMPLATES.find((t) => t.key === "gym-bag")!;

describe("kits", () => {
  it("fills a template from in-stock, photographed products by whole-word title match and publishes it at 3+ items", async () => {
    const s = await suppliers();
    await product("Protein Shaker Bottle 700ml", { supplierId: s.live, price: 899 });
    await product("Weight Lifting Straps Pair", { supplierId: s.live, price: 1299 });
    await product("Resistance Bands Set of 5", { supplierId: s.live, price: 1599 });
    await product("Shakerless thing", { supplierId: s.live }); // "shaker" only as part of a word: no match
    await product("Jump Rope Speed", { supplierId: s.live, available: false }); // out of stock: skipped
    await product("Gym Bag Duffel", { supplierId: s.live, image: "" }); // no photo: skipped
    const r = await rebuildKits(db, { force: true });
    expect(r.kits!.find((k) => k.key === "gym-bag")).toEqual({ key: "gym-bag", filled: 3, slots: gym.slots.length, published: true });
    const [kit] = await storefrontKits(db, { slug: "gym-bag" });
    expect(kit.items.map((i) => [i.role, i.title])).toEqual([
      ["Shaker bottle", "Protein Shaker Bottle 700ml"],
      ["Lifting straps", "Weight Lifting Straps Pair"],
      ["Resistance bands", "Resistance Bands Set of 5"],
    ]);
    expect(kit.totalCents).toBe(899 + 1299 + 1599);
    // Templates with fewer than three matches are kept unpublished and never shown.
    expect((await storefrontKits(db)).map((k) => k.slug)).toEqual(["gym-bag"]);
  });

  it("only takes items from the kit's departments", async () => {
    const s = await suppliers();
    await product("Shaker Bottle", { supplierId: s.live });
    await product("Lifting Straps", { supplierId: s.live });
    await product("Resistance Band Leggings", { supplierId: s.live, dept: "clothing" }); // wrong department for the gym kit
    await product("Jump Rope", { supplierId: s.live, dept: "outdoors" });
    await rebuildKits(db, { force: true });
    expect((await storefrontKits(db, { slug: "gym-bag" }))[0].items.map((i) => i.title)).toEqual(["Shaker Bottle", "Lifting Straps", "Jump Rope"]);
  });

  it("never uses foods or drinks, prefers real suppliers, and uses each product in one kit only", async () => {
    const s = await suppliers();
    await product("Shaker Bottle Sandbox", { supplierId: s.mock, trend: 99 });
    await product("Shaker Bottle Real", { supplierId: s.live, trend: 1 });
    await product("Shaker Cup Two", { supplierId: s.live });
    await product("Energy drink shaker mix", { supplierId: s.live, ingestible: "ENERGY_DRINK", trend: 500 });
    await product("Lifting Straps", { supplierId: s.live });
    await product("Resistance Band", { supplierId: s.live });
    await product("Fruit Infuser Bottle", { supplierId: s.live });
    await product("Insulated Tumbler 30oz", { supplierId: s.live });
    await rebuildKits(db, { force: true });
    const [gymKit] = await storefrontKits(db, { slug: "gym-bag" });
    expect(gymKit.items[0].title).toBe("Shaker Bottle Real");
    const [drinks] = await storefrontKits(db, { slug: "drink-mixing" });
    expect(drinks.items.map((i) => i.title)).toEqual(["Fruit Infuser Bottle", "Shaker Cup Two", "Insulated Tumbler 30oz"]);
    const all = (await storefrontKits(db)).flatMap((k) => k.items.map((i) => i.title));
    expect(all).not.toContain("Energy drink shaker mix");
    expect(new Set(all).size).toBe(all.length);
  });

  it("keeps an owner-hidden kit hidden after a rebuild and waits six hours between automatic rebuilds", async () => {
    const s = await suppliers();
    for (const t of ["Shaker Bottle", "Lifting Straps", "Resistance Band"]) await product(t, { supplierId: s.live });
    const t0 = new Date("2026-12-09T10:00:00Z");
    await rebuildKits(db, { force: true, now: t0 });
    await db.kit.update({ where: { slug: "gym-bag" }, data: { hiddenByOwner: true } });
    expect(await rebuildKits(db, { now: new Date(t0.getTime() + 3600_000) })).toEqual({ skipped: "kits were rebuilt less than six hours ago" });
    await rebuildKits(db, { now: new Date(t0.getTime() + 7 * 3600_000) });
    expect(await storefrontKits(db)).toEqual([]);
    expect((await db.kit.findUniqueOrThrow({ where: { slug: "gym-bag" } })).hiddenByOwner).toBe(true);
  });

  it("drops items that stop being sellable and hides the kit when fewer than three remain; sandbox items vanish in production", async () => {
    const s = await suppliers();
    const a = await product("Shaker Bottle", { supplierId: s.live });
    await product("Lifting Straps", { supplierId: s.live });
    await product("Resistance Band", { supplierId: s.mock });
    await product("Jump Rope", { supplierId: s.live });
    await rebuildKits(db, { force: true });
    expect((await storefrontKits(db, { slug: "gym-bag" }))[0].items).toHaveLength(4);
    process.env.STORE_MODE = "production";
    expect((await storefrontKits(db, { slug: "gym-bag" }))[0].items.map((i) => i.title)).toEqual(["Shaker Bottle", "Lifting Straps", "Jump Rope"]);
    await db.variant.updateMany({ where: { productId: a.p.id }, data: { available: false } });
    expect(await storefrontKits(db, { slug: "gym-bag" })).toEqual([]);
  });

  it("adds the shopper's chosen option only when it belongs to the item, otherwise the cheapest", async () => {
    const s = await suppliers();
    const tee = await product("Gym Towel Quick Dry", { supplierId: s.live, variants: [["Large", 1500], ["Small", 1200]] });
    await product("Shaker Bottle", { supplierId: s.live, price: 800 });
    await product("Lifting Straps", { supplierId: s.live, price: 900 });
    await rebuildKits(db, { force: true });
    const [kit] = await storefrontKits(db, { slug: "gym-bag" });
    const towel = kit.items.find((i) => i.role === "Towel")!;
    expect(towel.variants.map((v) => v.label)).toEqual(["Small", "Large"]); // cheapest first
    const large = tee.variants.find((v) => v.optionLabel === "Large")!.id;
    const picked = chosenVariants(kit, (pid) => (pid === tee.p.id ? large : "someone-elses-variant"));
    expect(picked).toContain(large);
    expect(picked).toHaveLength(3);
    expect(kit.totalCents).toBe(800 + 900 + 1200);
  });
});
