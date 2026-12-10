import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { DEPARTMENTS, REQUIRED_DEPARTMENT_SLUGS, builtinCategorySlug, kindForSlug } from "../catalog/taxonomy";
import { seedTaxonomy } from "../catalog/seed-taxonomy";
import { resolveSupplierCategory, setCategoryMapping, unmappedQueue } from "../catalog/category-mapping";
import { checkIngestibleGate, inferIngestibleKind, type IngestibleFacts } from "../compliance/gate";
import { evaluateNeverSell, isOverridable, NEVER_SELL_RULES, overrideNeverSellRule, OverrideRefused, revokeOverride } from "../compliance/never-sell";
import { findDisallowedClaims, stripClaims, SUPPLEMENT_DISCLAIMER } from "../compliance/claims";
import { refreshProductCompliance } from "../compliance/evaluate";
import { saveProductFacts, FactsError } from "../compliance/admin";
import { importFromSupplier } from "../automation/import";
import { submitOrderToSuppliers } from "../automation/fulfillment";
import { MockSupplier } from "../supplier/mock/adapter";
import { queryProducts } from "../storefront/search";
import { sellableProductWhere, sellableVariantWhere } from "../storefront/visibility";
import type { SupplierAdapter, SupplierProductDetail } from "../supplier/types";
import { rowsToProducts } from "../supplier/feed/adapter";

const URL = process.env.TEST_DATABASE_URL ?? "postgresql://smash:smash_dev@localhost:5432/smash_market_test?schema=public";
const db = new PrismaClient({ datasources: { db: { url: URL } } });

beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "OrderEvent","SupplierOrder","OrderItem","Order","CartItem","Cart","WishlistItem","Review","SupplierVariant","SupplierListing","Variant","Product","Category","CategoryMapping","ComplianceNotice","ComplianceOverride","SupplierReliability","Supplier","ControlSettings","AuditLog","Refund","Customer" RESTART IDENTITY CASCADE`);
});

function detail(id: string, title: string, category: string | undefined, extra: Partial<SupplierProductDetail> = {}): SupplierProductDetail {
  return {
    externalId: id, title, description: `${title}. A plain description.`, imageUrls: [`https://img.example.com/${id}.jpg`], category,
    sellPriceCents: 3000, restricted: false, recalled: false, originCountry: "US",
    variants: [{ externalVariantId: `${id}-v1`, optionLabel: "Standard", costCents: 500, stock: 50 }], ...extra,
  };
}
const FULL_SUPP = {
  ingredients: "Whey protein isolate, cocoa, sunflower lecithin", allergens: ["milk", "soy"], netQuantity: "2 lb (907 g)", manufacturer: "Acme Nutrition LLC",
  ageRestriction: null as number | null,
  supplementFacts: { servingSize: "1 scoop (31 g)", servingsPerContainer: "29", rows: [{ name: "Protein", amount: "25 g", dailyValue: "50%" }] },
};
const import1 = (items: SupplierProductDetail[]) => importFromSupplier(db, new MockSupplier(items), { pagesPerKeyword: 1, pageSize: 50 });
const byTitle = (t: string) => db.product.findFirstOrThrow({ where: { title: t } });
const sellable = async (id: string) => (await db.product.count({ where: { id, ...sellableProductWhere() } })) === 1;

describe("taxonomy", () => {
  it("seeds every requested department, idempotently, with parents and kinds", async () => {
    const a = await seedTaxonomy(db);
    const b = await seedTaxonomy(db);
    expect(a.categories).toBe(b.categories);
    for (const slug of REQUIRED_DEPARTMENT_SLUGS) {
      const c = await db.category.findUnique({ where: { slug } });
      expect(c, slug).not.toBeNull();
      expect(c!.parentId).toBeNull();
    }
    expect(await db.category.count()).toBe(DEPARTMENTS.flatMap((d) => [d, ...(d.children ?? [])]).length);
    const protein = await db.category.findUniqueOrThrow({ where: { slug: "protein-powders-creatine" }, include: { parent: true } });
    expect(protein.parent?.slug).toBe("supplements");
    expect(kindForSlug("protein-powders-creatine")).toBe("SUPPLEMENT");
    expect(kindForSlug("pet-food-treats")).toBe("PET_FOOD");
    expect(kindForSlug("pet-toys-accessories")).toBeNull();
    expect(kindForSlug("energy-drink-cans")).toBe("ENERGY_DRINK");
    expect(kindForSlug("snacks")).toBe("FOOD");
    expect(kindForSlug("tools")).toBeNull();
  });

  it("maps supplier category names to departments, and leaves unknown ones in the unmapped queue", async () => {
    await seedTaxonomy(db);
    expect(builtinCategorySlug("Home Decor")).toBe("home-decor");
    expect(builtinCategorySlug("Pet food")).toBe("pet-food-treats");
    expect(builtinCategorySlug("Sports & Outdoors")).toBe("outdoors");
    expect(builtinCategorySlug("Gadgets")).toBeNull();
    const ok = await resolveSupplierCategory(db, "cj", "Kitchen", "Mug");
    expect(ok.status).toBe("MAPPED");
    const miss = await resolveSupplierCategory(db, "cj", "Gadgets", "Widget");
    expect(miss.status).toBe("UNMAPPED");
    await resolveSupplierCategory(db, "cj", "gadgets", "Widget 2");
    const q = await unmappedQueue(db);
    expect(q).toHaveLength(1);
    expect(q[0].seenCount).toBe(2);
    expect(q[0].sampleTitle).toBe("Widget");
  });

  it("an unmapped category holds the product; mapping it in the queue clears the hold", async () => {
    await seedTaxonomy(db);
    const r = await import1([detail("U1", "Widget Organiser", "Gadgets")]);
    expect(r.held).toBe(1);
    const p = await byTitle("Widget Organiser");
    expect(p.complianceStatus).toBe("HELD");
    expect(await sellable(p.id)).toBe(false);
    expect((await db.complianceCase.findMany({ where: { productId: p.id, kind: "CATEGORY", status: "OPEN" } }))).toHaveLength(1);
    const row = (await unmappedQueue(db))[0];
    const tools = await db.category.findUniqueOrThrow({ where: { slug: "tools" } });
    const out = await setCategoryMapping(db, row.id, { categoryId: tools.id });
    expect(out.reevaluated).toBe(1);
    const after = await db.product.findUniqueOrThrow({ where: { id: p.id } });
    expect(after.complianceStatus).toBe("CLEARED");
    expect(after.categoryId).toBe(tools.id);
    expect(await sellable(p.id)).toBe(true);
    expect(await db.auditLog.count({ where: { action: "category.map" } })).toBe(1);
  });

  it("an ignored supplier category keeps its products unsellable", async () => {
    await import1([detail("I1", "Odd Item", "Misc Stuff")]);
    const row = (await unmappedQueue(db))[0];
    await setCategoryMapping(db, row.id, { ignore: true });
    expect(await unmappedQueue(db)).toHaveLength(0);
    const again = await resolveSupplierCategory(db, "mock", "Misc Stuff");
    expect(again.status).toBe("IGNORED");
    expect(await sellable((await byTitle("Odd Item")).id)).toBe(false);
  });
});

describe("ingestible gate (pure)", () => {
  const complete: Record<string, IngestibleFacts> = {
    FOOD: { kind: "FOOD", ingredients: "Corn, salt", allergensDeclared: true, allergens: [], factsPanelUrl: "https://x/y.png", netQuantity: "10 oz", manufacturer: "Acme" },
    SUPPLEMENT: { kind: "SUPPLEMENT", ingredients: "Creatine monohydrate", allergensDeclared: true, supplementFacts: { rows: [{ name: "Creatine", amount: "5 g" }] }, netQuantity: "300 g", importerName: "Acme Imports", disclaimerText: SUPPLEMENT_DISCLAIMER, ageReviewed: true },
    ENERGY_DRINK: { kind: "ENERGY_DRINK", ingredients: "Carbonated water, caffeine", allergensDeclared: true, factsPanelUrl: "https://x/y.png", netQuantity: "16 fl oz", manufacturer: "Acme", caffeineDeclared: true, caffeineMg: 160, ageReviewed: true, ageRestriction: 18 },
    PET_FOOD: { kind: "PET_FOOD", ingredients: "Chicken, rice", factsPanelUrl: "https://x/ga.png", netQuantity: "5 lb", manufacturer: "Acme Pet" },
  };
  it("passes complete records of every kind", () => {
    for (const [k, f] of Object.entries(complete)) expect(checkIngestibleGate(f), k).toEqual([]);
  });
  it.each([
    ["FOOD", { ingredients: "" }, "ingredients"],
    ["FOOD", { allergensDeclared: false, allergens: [] }, "allergens"],
    ["FOOD", { factsPanelUrl: null }, "facts-panel"],
    ["FOOD", { netQuantity: " " }, "net-quantity"],
    ["FOOD", { manufacturer: null, importerName: null }, "manufacturer"],
    ["SUPPLEMENT", { supplementFacts: { rows: [] } }, "facts-panel"],
    ["SUPPLEMENT", { disclaimerText: "Great product" }, "disclaimer"],
    ["SUPPLEMENT", { disclaimerText: "These statements have not been evaluated by the Food and Drug Administration." }, "disclaimer"],
    ["SUPPLEMENT", { ageReviewed: false }, "age-flag"],
    ["ENERGY_DRINK", { caffeineDeclared: false }, "caffeine"],
    ["ENERGY_DRINK", { caffeineMg: null }, "caffeine"],
    ["ENERGY_DRINK", { ageRestriction: null }, "age-caffeine"],
    ["ENERGY_DRINK", { ageRestriction: 16 }, "age-caffeine"],
    ["PET_FOOD", { ingredients: null }, "ingredients"],
    ["PET_FOOD", { factsPanelUrl: null }, "facts-panel"],
  ] as const)("%s fails without %j", (kind, patch, code) => {
    const codes = checkIngestibleGate({ ...complete[kind], ...patch } as IngestibleFacts).map((f) => f.code);
    expect(codes).toContain(code);
  });
  it("accepts a zero-caffeine statement and does not need an age restriction for it", () => {
    expect(checkIngestibleGate({ ...complete.ENERGY_DRINK, caffeineMg: 0, ageRestriction: null })).toEqual([]);
  });
  it("pet food needs no allergen statement", () => {
    expect(checkIngestibleGate(complete.PET_FOOD).map((f) => f.code)).not.toContain("allergens");
  });
  it("infers an ingestible kind from text", () => {
    expect(inferIngestibleKind("Chocolate whey protein powder 2lb")).toBe("SUPPLEMENT");
    expect(inferIngestibleKind("Berry energy drink 12 pack")).toBe("ENERGY_DRINK");
    expect(inferIngestibleKind("Dog food chicken 5 lb")).toBe("PET_FOOD");
    expect(inferIngestibleKind("Silicone spatula")).toBeNull();
  });
});

describe("ingestible gate wired into import", () => {
  it("publishes a complete supplement, with the disclaimer filled in", async () => {
    const r = await import1([detail("S1", "Chocolate Whey Protein 2lb", "Protein Powder", { compliance: FULL_SUPP })]);
    expect(r.published).toBe(1);
    const p = await byTitle("Chocolate Whey Protein 2lb");
    expect(p.complianceStatus).toBe("CLEARED");
    expect(p.ingestibleKind).toBe("SUPPLEMENT");
    expect(p.disclaimerText).toBe(SUPPLEMENT_DISCLAIMER);
    expect(await sellable(p.id)).toBe(true);
  });

  it("holds a supplement with no facts panel and keeps it out of search, product lookup and cart", async () => {
    const { supplementFacts: _drop, ...partial } = FULL_SUPP;
    void _drop;
    const r = await import1([detail("S2", "Creatine Monohydrate 300g", "Supplements", { compliance: partial })]);
    expect(r.held).toBe(1);
    expect(r.published).toBe(0);
    const p = await byTitle("Creatine Monohydrate 300g");
    expect(p.complianceStatus).toBe("HELD");
    expect(p.published).toBe(false);
    expect(JSON.stringify(p.complianceReasons)).toContain("Supplement Facts panel");
    expect(await sellable(p.id)).toBe(false);
    expect((await queryProducts({ q: "creatine" })).total).toBe(0);
    expect(await db.variant.count({ where: { productId: p.id, ...sellableVariantWhere() } })).toBe(0);
    const c = await db.complianceCase.findFirstOrThrow({ where: { productId: p.id, kind: "INGESTIBLE" } });
    expect(c.status).toBe("OPEN");
    // The owner's publish toggle cannot override this either: sellable stays false even if the flag is forced.
    await db.product.update({ where: { id: p.id }, data: { published: true } });
    expect(await sellable(p.id)).toBe(false);
  });

  it("completing the data through the review queue clears the hold; a bad edit does not", async () => {
    await import1([detail("S3", "Daily Multivitamin 90ct", "Vitamins", { compliance: { ingredients: "Vitamin C, zinc", netQuantity: "90 tablets" } })]);
    const p = await byTitle("Daily Multivitamin 90ct");
    expect(p.complianceStatus).toBe("HELD");
    const partial = await saveProductFacts(db, p.id, { manufacturer: "Acme Nutrition", allergens: [], allergensDeclared: true });
    expect(partial.status).toBe("HELD");
    const done = await saveProductFacts(db, p.id, { supplementFacts: { rows: [{ name: "Vitamin C", amount: "90 mg" }] }, ageReviewed: true });
    expect(done.status).toBe("CLEARED");
    expect(await sellable(p.id)).toBe(true);
    expect((await db.complianceCase.findFirstOrThrow({ where: { productId: p.id, kind: "INGESTIBLE" } })).status).toBe("RESOLVED");
    const broken = await saveProductFacts(db, p.id, { disclaimerText: "Trust us" });
    expect(broken.status).toBe("HELD");
    await expect(saveProductFacts(db, p.id, { taxCode: "bogus" })).rejects.toThrow(FactsError);
  });

  it("holds an energy drink without a caffeine statement, and one with high caffeine but no age flag", async () => {
    const base = { ingredients: "Water, caffeine", allergens: [] as string[], netQuantity: "16 fl oz", manufacturer: "Acme Beverage", ageRestriction: null as number | null, supplementFacts: FULL_SUPP.supplementFacts };
    await import1([
      detail("E1", "Citrus Energy Drink 12 Pack", "Energy Drinks", { compliance: base }),
      detail("E2", "Mega Energy Drink 6 Pack", "Energy Drinks", { compliance: { ...base, caffeineMg: 300 } }),
      detail("E3", "Light Energy Drink 4 Pack", "Energy Drinks", { compliance: { ...base, caffeineMg: 80 } }),
    ]);
    const e1 = await byTitle("Citrus Energy Drink 12 Pack");
    const e2 = await byTitle("Mega Energy Drink 6 Pack");
    const e3 = await byTitle("Light Energy Drink 4 Pack");
    expect(e1.complianceStatus).toBe("HELD");
    expect(JSON.stringify(e1.complianceReasons)).toContain("caffeine statement");
    expect(e2.complianceStatus).toBe("HELD");
    expect(JSON.stringify(e2.complianceReasons)).toContain("age restriction");
    expect(e3.complianceStatus).toBe("CLEARED");
    expect((await saveProductFacts(db, e2.id, { ageRestriction: 18 })).status).toBe("CLEARED");
  });

  it("holds food and pet food without ingredients, and clears them when complete", async () => {
    await import1([
      detail("F1", "Sea Salt Popcorn 10oz", "Snacks"),
      detail("P1", "Chicken Dog Food 5 lb", "Pet Food", { compliance: { ingredients: "Chicken, rice", netQuantity: "5 lb", manufacturer: "Acme Pet", supplementFacts: { rows: [{ name: "Crude protein", amount: "min 24%" }] } } }),
    ]);
    expect((await byTitle("Sea Salt Popcorn 10oz")).complianceStatus).toBe("HELD");
    expect((await byTitle("Chicken Dog Food 5 lb")).complianceStatus).toBe("CLEARED");
  });

  it("holds an ingestible-looking product filed under a general department until the owner records an override", async () => {
    await import1([detail("M1", "Strawberry Protein Bar Box", "Kitchen")]);
    const p = await byTitle("Strawberry Protein Bar Box");
    expect(p.complianceStatus).toBe("HELD");
    expect(JSON.stringify(p.complianceReasons)).toContain("looks like");
    await overrideNeverSellRule(db, p.id, "ingestible-inference", "Confirmed this is a plastic storage box sold empty");
    expect((await refreshProductCompliance(db, p.id)).status).toBe("CLEARED");
  });

  it("re-importing does not overwrite owner-entered facts, and fills fields that are still empty", async () => {
    await import1([detail("S9", "Pre-Workout Berry 30 Servings", "Pre-Workout", { compliance: { ingredients: "Citrulline" } })]);
    const p = await byTitle("Pre-Workout Berry 30 Servings");
    await saveProductFacts(db, p.id, { ingredients: "Owner edited list", manufacturer: "Owner Co" });
    await import1([detail("S9", "Pre-Workout Berry 30 Servings", "Pre-Workout", { compliance: { ingredients: "Supplier list", netQuantity: "300 g" } })]);
    const after = await db.product.findUniqueOrThrow({ where: { id: p.id } });
    expect(after.ingredients).toBe("Owner edited list");
    expect(after.netQuantity).toBe("300 g");
  });
});

describe("both import paths go through the gate", () => {
  it("the catalogue-cursor walk (listCatalogPage) holds and blocks exactly like the keyword walk", async () => {
    const items = [
      detail("W1", "Plain steel pliers", "Tools"),
      detail("W2", "Disposable vape 5000 puffs", "Tools"),
      detail("W3", "Creatine Monohydrate 500g", "Supplements"),
      detail("W4", "Chocolate Whey Protein 5lb", "Protein Powder", { compliance: FULL_SUPP }),
    ];
    const adapter = {
      code: "walker", name: "Walker", supportsNeutralPackaging: false,
      searchProducts: async () => { throw new Error("keyword path must not be used"); },
      getProduct: async (id: string) => items.find((i) => i.externalId === id) ?? null,
      getFreight: async () => [{ method: "std", costCents: 300, minDays: 3, maxDays: 7 }],
      createOrder: async () => { throw new Error("not used"); }, getTracking: async () => null, cancelOrder: async () => {},
      listCatalogPage: async (cursor: string | null) => (cursor === null ? { items: items.slice(0, 2), nextCursor: "2" } : { items: items.slice(2), nextCursor: null }),
    } as unknown as SupplierAdapter;
    const r = await importFromSupplier(db, adapter, { pageSize: 2 });
    expect(r.scanned).toBe(4);
    expect(r.held).toBe(2);
    const st = Object.fromEntries((await db.product.findMany()).map((p) => [p.title, p.complianceStatus]));
    expect(st).toMatchObject({ "Plain steel pliers": "CLEARED", "Disposable vape 5000 puffs": "BLOCKED", "Creatine Monohydrate 500g": "HELD", "Chocolate Whey Protein 5lb": "CLEARED" });
  });

  it("feed mapping passes product-safety columns through to the gate", async () => {
    const { products } = rowsToProducts([
      { id: "1", title: "Lime Energy Drink 12 Pack", cost: "9.00", stock: "20", img: "https://img.example.com/1.jpg", cat: "Energy Drinks", ing: "Water, caffeine", alg: "none-listed", net: "12 x 12 fl oz", mfr: "Acme Beverage", caf: "0", gtin: "0-12345-67890-5" },
    ], { format: "csv", idField: "id", titleField: "title", priceField: "cost", stockField: "stock", imageField: "img", categoryField: "cat", ingredientsField: "ing", allergensField: "alg", netQuantityField: "net", manufacturerField: "mfr", caffeineMgField: "caf", upcField: "gtin" });
    expect(products[0].compliance).toMatchObject({ ingredients: "Water, caffeine", netQuantity: "12 x 12 fl oz", manufacturer: "Acme Beverage", caffeineMg: 0, upc: "0-12345-67890-5" });
    const { products: bare } = rowsToProducts([{ id: "2", title: "Mug", cost: "3", img: "https://img.example.com/2.jpg" }], { format: "csv", idField: "id", titleField: "title", priceField: "cost", imageField: "img" });
    expect(bare[0].compliance).toBeUndefined();
    await import1(products.map((p) => ({ ...p, externalId: `F-${p.externalId}` })));
    const p = await byTitle("Lime Energy Drink 12 Pack");
    expect(p.upc).toBe("012345678905");
    expect(p.caffeineDeclared).toBe(true);
  });
});

describe("never-sell list", () => {
  const blocked: [string, string][] = [
    ["weapons", "Tactical handgun holster and pistol grip"], ["weapons", "Butterfly knife trainer"], ["weapons", "Pepper spray keychain"],
    ["ammunition", "9mm rounds 50 count ammo box"], ["ammunition", "Hollow point cartridges"],
    ["tobacco-vape", "Disposable vape 5000 puffs"], ["tobacco-vape", "Premium cigars sampler"], ["tobacco-vape", "Nicotine pouches mint"],
    ["alcohol", "Small batch bourbon whiskey 750ml"], ["alcohol", "Craft beer variety 12 pack"], ["alcohol", "Alcohol 40% vodka"],
    ["prescription-drugs", "Semaglutide weight loss pen"], ["prescription-drugs", "Sildenafil 100mg tablets"], ["prescription-drugs", "Prescription only sleep aid"], ["prescription-drugs", "Delta-8 THC gummies"],
    ["sarms-unapproved", "Ostarine MK-2866 capsules"], ["sarms-unapproved", "RAD-140 SARM stack"], ["sarms-unapproved", "DMAA pre workout"], ["sarms-unapproved", "Anabolic steroid alternative"],
    ["drug-claims", "Herbal tea that cures cancer"], ["drug-claims", "FDA approved joint formula"], ["drug-claims", "Treats diabetes naturally"],
    ["counterfeit", "Replica designer handbag"], ["counterfeit", "AAA quality sneakers"],
    ["protected-brand", "Nike Air running shoes"], ["protected-brand", "Rolex style Submariner watch"],
  ];
  it.each(blocked)("%s rule matches %j", (rule, title) => {
    expect(evaluateNeverSell({ title }).map((m) => m.ruleId)).toContain(rule);
  });
  const fine = ["Silicone spatula", "Wine glass set of 4", "Wine rack for kitchen", "Beer mug 20oz", "Isopropyl alcohol wipes 100ct", "Alcohol-free mouthwash", "Ceramic coffee mug", "Cotton hoodie", "Bullet journal notebook", "USB-C cable", "Dog chew toy", "Lip balm set", "Yoga mat 6mm", "Dry erase marker set", "Stainless steel straw set"];
  it.each(fine)("does not flag %j", (title) => {
    expect(evaluateNeverSell({ title }).filter((m) => m.severity === "HARD")).toEqual([]);
  });
  it("catches category-only signals and supplier/recall flags", () => {
    expect(evaluateNeverSell({ title: "Item 77", supplierCategory: "Firearms & Accessories" }).map((m) => m.ruleId)).toContain("weapons");
    expect(evaluateNeverSell({ title: "Item 78", supplierRecalled: true }).map((m) => m.ruleId)).toContain("recalled");
    expect(evaluateNeverSell({ title: "Item 79", supplierRestricted: true })[0].ruleId).toBe("supplier-restricted");
  });
  it("marks weapon, ammo, tobacco, alcohol, Rx, SARM, claims and recall rules as hard", () => {
    for (const id of ["weapons", "ammunition", "tobacco-vape", "alcohol", "prescription-drugs", "sarms-unapproved", "drug-claims", "recalled"]) {
      expect(NEVER_SELL_RULES.find((r) => r.id === id)?.severity).toBe("HARD");
      expect(isOverridable(id)).toBe(false);
    }
    expect(isOverridable("counterfeit")).toBe(true);
  });

  it("blocks matching products at import, and they never become sellable", async () => {
    const r = await import1([
      detail("N1", "Disposable vape 5000 puffs", "Kitchen"), detail("N2", "Craft beer 12 pack", "Kitchen"),
      detail("N3", "Rifle scope mount", "Tools"), detail("N4", "Ammo storage can", "Tools"), detail("N5", "Plain steel pliers", "Tools"),
    ]);
    expect(r.published).toBe(1);
    const rows = await db.product.findMany({ orderBy: { title: "asc" } });
    const status = Object.fromEntries(rows.map((p) => [p.title, p.complianceStatus]));
    expect(status["Disposable vape 5000 puffs"]).toBe("BLOCKED");
    expect(status["Craft beer 12 pack"]).toBe("BLOCKED");
    expect(status["Ammo storage can"]).toBe("BLOCKED");
    expect(status["Plain steel pliers"]).toBe("CLEARED");
    for (const p of rows.filter((x) => x.complianceStatus === "BLOCKED")) expect(await sellable(p.id)).toBe(false);
  });

  it("a supplier recall flag blocks the product; a sync-style re-check keeps it blocked", async () => {
    await import1([detail("R1", "Baby bottle warmer", "Kitchen", { recalled: true })]);
    const p = await byTitle("Baby bottle warmer");
    expect(p.complianceStatus).toBe("BLOCKED");
    expect((await refreshProductCompliance(db, p.id)).status).toBe("BLOCKED");
  });

  it("override: REVIEW rule can be overridden with a reason and an audit trail; HARD rules cannot", async () => {
    await import1([detail("O1", "Nike Air Zoom trainers", "Clothing", { brand: "Nike" }), detail("O2", "Hunting rifle scope", "Tools")]);
    const nike = await byTitle("Nike Air Zoom trainers");
    const scope = await byTitle("Hunting rifle scope");
    expect(nike.complianceStatus).toBe("BLOCKED");
    await expect(overrideNeverSellRule(db, nike.id, "protected-brand", "short")).rejects.toThrow(OverrideRefused);
    await expect(overrideNeverSellRule(db, scope.id, "weapons", "owner says it is fine really")).rejects.toThrow(OverrideRefused);
    expect((await db.complianceOverride.count())).toBe(0);
    const ov = await overrideNeverSellRule(db, nike.id, "protected-brand", "Authorised reseller agreement 2026-11 on file");
    expect((await refreshProductCompliance(db, nike.id)).status).toBe("CLEARED");
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "compliance.override" } });
    expect(audit.detail).toMatchObject({ productId: nike.id, ruleId: "protected-brand", overrideId: ov.id });
    expect((await refreshProductCompliance(db, scope.id)).status).toBe("BLOCKED");
    // Revoking puts the product back on the block list, and the revoke is audited.
    await revokeOverride(db, ov.id);
    expect((await refreshProductCompliance(db, nike.id)).status).toBe("BLOCKED");
    expect(await db.auditLog.count({ where: { action: "compliance.override.revoke" } })).toBe(1);
  });
});

describe("claims filter", () => {
  it.each([
    "This tea cures cancer", "Treats type 2 diabetes", "Helps prevent Alzheimer's disease", "FDA approved formula", "Clinically proven to burn fat",
    "Lose 20 pounds in a month", "Guaranteed weight loss", "A miracle cure for everything", "Lowers high blood pressure fast", "Replaces your medication",
  ])("blocks %j", (t) => expect(findDisallowedClaims(t).length).toBeGreaterThan(0));
  it.each([
    "Supports healthy joints and muscle recovery", "Great for post-workout hydration", "Concrete curing blanket", "Dog treats for training", "Contains 25 g protein per serving", "Supports immune health",
  ])("allows %j", (t) => expect(findDisallowedClaims(t)).toEqual([]));
  it("strips claim sentences from display text", () => {
    const out = stripClaims("Tasty vanilla blend. Cures diabetes! Mixes easily with water.");
    expect(out.text).toBe("Tasty vanilla blend. Mixes easily with water.");
    expect(out.removed).toHaveLength(1);
  });
  it("blocks a supplement whose description makes a disease claim, until the description is fixed", async () => {
    await import1([detail("C1", "Joint Formula Capsules", "Vitamins", { description: "Joint formula. Treats arthritis and reverses aging.", compliance: { ...FULL_SUPP, supplementFacts: FULL_SUPP.supplementFacts } })]);
    const p = await byTitle("Joint Formula Capsules");
    expect(p.complianceStatus).toBe("BLOCKED");
    expect(await sellable(p.id)).toBe(false);
    const fixed = await saveProductFacts(db, p.id, { description: "Joint formula with glucosamine to support joint comfort." });
    expect(fixed.status).toBe("CLEARED");
  });
});

describe("fulfilment guard", () => {
  it("puts a paid order with a blocked or quarantined product on hold instead of sending it to a supplier", async () => {
    await import1([detail("G1", "Plain steel pliers", "Tools")]);
    const p = await byTitle("Plain steel pliers");
    const v = await db.variant.findFirstOrThrow({ where: { productId: p.id } });
    const order = await db.order.create({
      data: { number: "T-1", email: "a@b.co", status: "PAID", subtotalCents: 1000, totalCents: 1000, shippingAddress: {}, items: { create: [{ variantId: v.id, productId: p.id, quantity: 1, unitPriceCents: 1000 }] } },
    });
    await db.product.update({ where: { id: p.id }, data: { complianceStatus: "QUARANTINED" } });
    const controls = { liveCheckoutEnabled: false, supplierOrdersEnabled: true, emergencyShutdown: false, dailySupplierSpendCapCents: 1e7, perOrderSupplierCapCents: 1e6 };
    const res = await submitOrderToSuppliers(db, order.id, new Map(), controls);
    expect(res[0].outcome).toBe("SKIPPED");
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("ON_HOLD");
    expect(await db.orderEvent.count({ where: { orderId: order.id, message: { contains: "compliance hold" } } })).toBe(1);
    expect(await db.supplierOrder.count()).toBe(0);
  });
});

describe("children's products", () => {
  const ids = (input: Parameters<typeof evaluateNeverSell>[0]) => evaluateNeverSell(input).map((m) => m.ruleId);
  it("holds items made for kids, from the title or the supplier category", () => {
    expect(ids({ title: "Home Wear Short-sleeved Cotton Pajamas For Little Girls" })).toContain("childrens-product");
    expect(ids({ title: "Toddler Learning Tower" })).toContain("childrens-product");
    expect(ids({ title: "Plush Bunny", supplierCategory: "Mother & Kids > Baby Toys" })).toContain("childrens-product");
  });
  it("leaves pet items, colours and warnings alone", () => {
    expect(ids({ title: "Cat Interactive Scratching Toy Massage Brush" })).not.toContain("childrens-product");
    expect(ids({ title: "Baby Blue Ceramic Mug" })).not.toContain("childrens-product");
    expect(ids({ title: "Rechargeable Night Light", description: "Keep out of reach of children." })).not.toContain("childrens-product");
  });
});
