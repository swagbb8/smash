import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { analyzeCart, findDuplicates, inBulk, pickCheaper, pickFaster, productType, projectGaps, similarity, titleTokens, type Alternative, type SmartLine } from "../storefront/smart-cart";

const line = (o: Partial<SmartLine> = {}): SmartLine => ({ variantId: "va", productId: "pa", title: "Telescopic Carbon Fishing Rod 2.1m", quantity: 1, unitPriceCents: 3_000, categoryId: "c1", deliveryDaysMax: 12, supplierId: "s1", variantCount: 1, ...o });
const alt = (o: Partial<Alternative> = {}): Alternative => ({ productId: "pb", slug: "pb", title: "Carbon Telescopic Fishing Rod 1.8m", image: "https://x/y.jpg", variantId: "vb", priceCents: 2_000, deliveryDaysMax: 12, supplierId: "s1", variantCount: 1, similarity: 0.8, match: "look-alike", ...o });

describe("Smart Cart rules", () => {
  it("compares titles by their distinctive words, ignoring filler and sizes", () => {
    expect(titleTokens("NEW Hot Sale 2pcs Portable Fishing Rods 210")).toEqual(["fishing", "rod"]);
    expect(similarity("Telescopic Carbon Fishing Rod 2.1m", "Carbon Telescopic Fishing Rod 1.8m")).toBeGreaterThanOrEqual(0.5);
    expect(similarity("Telescopic Carbon Fishing Rod", "Wireless Gaming Mouse")).toBe(0);
  });

  it("suggests a cheaper look-alike only for a real saving and not if it arrives much later", () => {
    expect(pickCheaper(line(), [alt()])?.productId).toBe("pb");
    expect(pickCheaper(line(), [alt({ priceCents: 2_950 })])).toBeNull(); // 50 cents is not worth a swap
    expect(pickCheaper(line(), [alt({ deliveryDaysMax: 20 })])).toBeNull(); // 8 days slower
    expect(pickCheaper(line(), [alt({ similarity: 0.3, match: "same-type", type: "fishing rod" })])?.productId).toBe("pb"); // another fishing rod
    expect(pickCheaper(line(), [alt({ productId: "t", priceCents: 1_000, similarity: 0.3, match: "same-type", type: "fishing rod" }), alt({ productId: "l", priceCents: 2_000 })])?.productId).toBe("l"); // look-alike first
    expect(pickCheaper(line(), [alt({ priceCents: 2_500, productId: "p1" }), alt({ priceCents: 1_800, productId: "p2" })])?.productId).toBe("p2");
  });

  it("suggests a faster look-alike only when delivery is known, clearly sooner and at most 10% dearer", () => {
    expect(pickFaster(line(), [alt({ deliveryDaysMax: 6, priceCents: 3_200 })])?.productId).toBe("pb");
    expect(pickFaster(line(), [alt({ deliveryDaysMax: 6, priceCents: 3_400 })])).toBeNull();
    expect(pickFaster(line(), [alt({ deliveryDaysMax: 10 })])).toBeNull();
    expect(pickFaster(line({ deliveryDaysMax: null }), [alt({ deliveryDaysMax: 3 })])).toBeNull();
  });

  it("knows product types from Build Mode, honouring their exclusions", () => {
    expect(productType("Tpe Two-color Yoga Mat Exercise")).toBe("yoga mat");
    expect(productType("Telescopic Carbon Fishing Rod")).toBe("fishing rod");
    expect(productType("Fishing Rod Holder Rack")).toBeNull();
    expect(productType("Ceramic Coffee Mug")).toBeNull();
  });

  it("flags the same product twice and near-identical items, but not merely related ones", () => {
    const d = findDuplicates([line(), line({ variantId: "vx" }), line({ variantId: "vy", productId: "py", title: "Fishing Tackle Box" })]);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ same: true });
    expect(findDuplicates([line(), line({ variantId: "v2", productId: "p2", title: "Carbon Telescopic Fishing Rod 2.1m Blue" })])).toHaveLength(1);
    expect(findDuplicates([line(), line({ variantId: "v2", productId: "p2", title: "Spinning Fishing Reel" })])).toHaveLength(0);
  });

  it("recognises a project from two of its pieces and lists the required pieces still missing", () => {
    const g = projectGaps([line(), line({ variantId: "v2", productId: "p2", title: "Spinning Fishing Reel 5.2:1" })]);
    expect(g?.project.key).toBe("fishing-kit");
    expect(g?.missing).toEqual(["Lures", "Tackle box"]);
    expect(projectGaps([line({ title: "Ceramic Coffee Mug" })])).toBeNull();
  });
});

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "CartItem","Cart","SupplierVariant","SupplierListing","Variant","Product","Category","Supplier" RESTART IDENTITY CASCADE`);
});

async function product(slug: string, title: string, priceCents: number, categoryId: string, supplierId: string, deliveryDaysMax: number, variants = 1) {
  const p = await db.product.create({ data: { slug, title, dedupeKey: slug, published: true, imageUrls: ["https://img.example/x.jpg"], categoryId } });
  const vs = [];
  for (let i = 0; i < variants; i++) vs.push(await db.variant.create({ data: { productId: p.id, sku: `${slug}-${i}`, optionLabel: i ? `Option ${i}` : "Default", priceCents: priceCents + i * 100 } }));
  await db.supplierListing.create({ data: { supplierId, productId: p.id, externalId: slug, status: "PUBLISHED", costCents: 500, deliveryDaysMax } });
  return { p, v: vs[0] };
}

describe("Smart Cart on a real cart", () => {
  it("finds a cheaper swap, a faster swap, and the missing kit pieces from live products", async () => {
    const s = await db.supplier.create({ data: { code: "cj", name: "CJ", enabled: true, connectionStatus: "CONNECTED" } });
    const cat = await db.category.create({ data: { slug: "outdoors", name: "Outdoors" } });
    const rod = await product("rod", "Telescopic Carbon Fishing Rod 2.1m", 3_000, cat.id, s.id, 12);
    await product("rod-cheap", "Carbon Telescopic Fishing Rod 1.8m", 1_900, cat.id, s.id, 12);
    const reel = await product("reel", "Metal Spinning Fishing Reel 5.2", 2_500, cat.id, s.id, 14);
    await product("reel-fast", "Spinning Fishing Reel Metal 5.2 Gear", 2_600, cat.id, s.id, 5, 2); // has options: no one-tap swap
    await product("lures", "Topwater Fishing Lure Set 10pcs", 1_200, cat.id, s.id, 10);
    await product("box", "Fishing Tackle Box Two Layer", 1_500, cat.id, s.id, 10);
    await db.cart.create({ data: { id: "cart-1" } });
    await db.cartItem.createMany({ data: [{ cartId: "cart-1", variantId: rod.v.id, quantity: 2 }, { cartId: "cart-1", variantId: reel.v.id, quantity: 1 }] });

    const r = await analyzeCart(db, "cart-1");
    const cheaper = r.suggestions.find((x) => x.kind === "cheaper");
    expect(cheaper).toMatchObject({ kind: "cheaper", saveCents: 2_200, swappable: true });
    const faster = r.suggestions.find((x) => x.kind === "faster");
    expect(faster).toMatchObject({ kind: "faster", daysSooner: 9, swappable: false });
    const complete = r.suggestions.filter((x) => x.kind === "complete").map((x) => (x.kind === "complete" ? x.role : ""));
    expect(complete.sort()).toEqual(["Lures", "Tackle box"]);
    expect(r.saveAllCents).toBe(2_200);
  });

  it("returns nothing for an empty or unknown cart", async () => {
    expect((await analyzeCart(db, "nobody")).suggestions).toEqual([]);
    expect((await analyzeCart(db, null)).checkedLines).toBe(0);
  });
});
