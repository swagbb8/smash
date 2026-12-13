import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { PrintifyAdapter, type PfyCatalogVariant } from "../supplier/printify/adapter";
import { approveStyle, ingestUpload, removeUniformBackground, saveAsset, uploadProblem } from "../originals/brand";
import { fitPlacement, pickVariants, runOriginals, toneForColor } from "../originals/pipeline";
import { noSleep, scriptedFetch } from "./fixtures/suppliers";

const png = (w: number, h: number, bg: string, fg = "#15133d") =>
  sharp({ create: { width: w, height: h, channels: 4, background: bg } })
    .composite([{ input: { create: { width: Math.round(w / 2), height: Math.round(h / 2), channels: 4, background: fg } }, left: Math.round(w / 4), top: Math.round(h / 4) }])
    .png().toBuffer();

describe("SMASH Originals rules", () => {
  it("puts a white logo on dark goods and a dark logo on light goods, and skips unknown colours", () => {
    expect(toneForColor("Black")).toBe("LIGHT_ON_DARK");
    expect(toneForColor("Dark Grey Heather")).toBe("LIGHT_ON_DARK");
    expect(toneForColor("White")).toBe("DARK_ON_LIGHT");
    expect(toneForColor("Athletic Heather")).toBe("DARK_ON_LIGHT");
    expect(toneForColor(undefined)).toBe("DARK_ON_LIGHT");
    expect(toneForColor("Tie-Dye Rainbow")).toBeNull();
  });

  it("keeps a few colours and normal sizes per tone", () => {
    const vs: PfyCatalogVariant[] = [];
    let id = 1;
    for (const color of ["Black", "Navy", "White", "Maroon", "Forest", "Asphalt", "Kelly"]) for (const size of ["S", "M", "L", "XL", "2XL", "3XL", "4XL", "5XL"]) vs.push({ id: id++, title: `${color} / ${size}`, options: { color, size } });
    const dark = pickVariants(vs, "LIGHT_ON_DARK");
    expect(new Set(dark.map((v) => v.options!.color)).size).toBe(4);
    expect(dark.map((v) => v.options!.color)).toContain("Black");
    expect(dark.some((v) => v.options!.size === "4XL")).toBe(false);
    expect(pickVariants(vs, "DARK_ON_LIGHT").every((v) => v.options!.color === "White")).toBe(true);
  });

  it("never stretches the logo: shrinks it to fit the print area and keeps it inside", () => {
    const wide = fitPlacement({ width: 3951, height: 4919 }, { width: 4500, height: 878 }, { scale: 0.72, y: 0.24 });
    expect(wide.scale).toBe(0.72);
    const short = fitPlacement({ width: 2700, height: 600 }, { width: 1500, height: 1500 }, { scale: 0.8, y: 0.5 });
    expect(short.scale).toBeLessThan(0.25); // a square badge on a short band must shrink to the band's height
    expect(short.y).toBeGreaterThan(0);
    expect(() => fitPlacement({ width: 3951, height: 4919 }, { width: 600, height: 120 }, { scale: 0.8, y: 0.3 })).toThrow(/prints at about/);
  });

  it("rejects unsafe or wrong files", async () => {
    expect(uploadProblem(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))).toMatch(/scripts/);
    expect(uploadProblem(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.test/x.png"/></svg>'))).toMatch(/links/);
    expect(uploadProblem(Buffer.from("GIF89a...."))).toMatch(/SVG or PNG/);
    expect(uploadProblem(await png(10, 10, "#ffffff"))).toBeNull();
  });

  it("removes a plain background around a logo but leaves the logo itself", async () => {
    const out = await removeUniformBackground(await png(200, 100, "#ffffff"));
    const { data, info } = await sharp(out!).raw().toBuffer({ resolveWithObject: true });
    expect(data[3]).toBe(0); // corner cleared
    const mid = ((info.height / 2) * info.width + info.width / 2) * 4;
    expect(data[mid + 3]).toBe(255); // logo kept
    expect(await removeUniformBackground(out!)).toBeNull(); // already transparent
  });
});

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "OriginalsJob","BrandAsset","BrandSettings","SupplierVariant","SupplierListing","Variant","Product","Category","Supplier","DiscoveryCursor" RESTART IDENTITY CASCADE`);
});

/** A small in-memory Printify: catalog, uploads, shop products, publishing and shipping quotes, as documented. */
function fakePrintify(opts: { failCreateOnce?: boolean } = {}) {
  const products: Record<string, { id: string; title: string; tags: string[]; variants: { id: number; cost: number; price: number; title: string; is_enabled: boolean; is_available: boolean }[]; images: { src: string; is_default: boolean }[]; blueprint_id: number; print_provider_id: number; visible: boolean; description: string }> = {};
  let n = 0; let failed = false;
  const tee: PfyCatalogVariant[] = [];
  let vid = 100;
  for (const color of ["Black", "White"]) for (const size of ["S", "M", "L"]) tee.push({ id: vid++, title: `${color} / ${size}`, options: { color, size }, placeholders: [{ position: "front", width: 3951, height: 4919 }] });
  const mug: PfyCatalogVariant[] = [{ id: 900, title: "11oz", options: {}, placeholders: [{ position: "front", width: 2475, height: 1155 }] }];
  const s = scriptedFetch([
    ["GET /v1/shops.json$", { body: [{ id: 77, title: "SMASH", sales_channel: "custom_integration" }] }],
    ["GET /v1/catalog/blueprints.json$", { body: [{ id: 12, title: "Unisex Jersey Short Sleeve Tee", brand: "Bella+Canvas" }, { id: 68, title: "Mug 11oz", brand: "Generic brand" }, { id: 5, title: "Something Else", brand: "X" }] }],
    ["GET /v1/catalog/blueprints/12/print_providers.json$", { body: [{ id: 29, title: "Monster Digital" }, { id: 3, title: "Overseas Print" }] }],
    ["GET /v1/catalog/blueprints/68/print_providers.json$", { body: [{ id: 1, title: "SPOKE" }] }],
    ["GET /v1/catalog/print_providers/29.json$", { body: { id: 29, title: "Monster Digital", location: { country: "US" } } }],
    ["GET /v1/catalog/print_providers/3.json$", { body: { id: 3, title: "Overseas Print", location: { country: "LV" } } }],
    ["GET /v1/catalog/print_providers/1.json$", { body: { id: 1, title: "SPOKE", location: { country: "US" } } }],
    ["GET /v1/catalog/blueprints/12/print_providers/29/shipping.json$", { body: { profiles: [{ variant_ids: [100], first_item: { cost: 475, currency: "USD" }, countries: ["US"] }] } }],
    ["GET /v1/catalog/blueprints/12/print_providers/3/shipping.json$", { body: { profiles: [{ variant_ids: [100], first_item: { cost: 300, currency: "USD" }, countries: ["US"] }] } }],
    ["GET /v1/catalog/blueprints/68/print_providers/1/shipping.json$", { body: { profiles: [{ variant_ids: [900], first_item: { cost: 699, currency: "USD" }, countries: ["US"] }] } }],
    ["GET /v1/catalog/blueprints/12/print_providers/29/variants.json$", { body: { id: 29, variants: tee } }],
    ["GET /v1/catalog/blueprints/68/print_providers/1/variants.json$", { body: { id: 1, variants: mug } }],
    ["POST /v1/uploads/images.json$", (c) => ({ body: { id: `img-${++n}`, file_name: (c.body as { file_name: string }).file_name, width: 4500, height: 878 } })],
    ["POST /v1/shops/77/products.json$", (c) => {
      if (opts.failCreateOnce && !failed) { failed = true; return { status: 400, body: { message: "temporarily unavailable" } }; }
      const id = `p${++n}`;
      const b = c.body as { title: string; tags: string[]; variants: { id: number; price: number }[]; blueprint_id: number; print_provider_id: number; description: string };
      products[id] = { id, title: b.title, tags: b.tags, description: b.description, blueprint_id: b.blueprint_id, print_provider_id: b.print_provider_id, visible: true,
        variants: b.variants.map((v) => ({ id: v.id, cost: 1150, price: v.price, title: `v${v.id}`, is_enabled: true, is_available: true })),
        images: [{ src: `https://images.printify.com/mockup/${id}.jpg`, is_default: true }] };
      return { body: products[id] };
    }],
    ["GET /v1/shops/77/products.json$", () => ({ body: { current_page: 1, last_page: 1, total: Object.keys(products).length, data: Object.values(products) } })],
    ["GET /v1/shops/77/products/", (c) => { const id = c.url.pathname.split("/").pop()!.replace(".json", ""); return products[id] ? { body: products[id] } : { status: 404, body: {} }; }],
    ["POST /v1/shops/77/products/", { body: {} }], // publish.json and publishing_succeeded.json
    ["POST /v1/shops/77/orders/shipping.json$", { body: { standard: 475 } }],
  ]);
  return { ...s, products, adapter: new PrintifyAdapter({ token: "t", fetchImpl: s.fn as never, sleep: noSleep }) };
}

async function seedBrand() {
  const art = await sharp({ create: { width: 4500, height: 878, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
  const dark = await sharp(art).composite([{ input: { create: { width: 4000, height: 700, channels: 4, background: "#15133d" } }, left: 250, top: 89 }]).png().toBuffer();
  const light = await sharp(art).composite([{ input: { create: { width: 4000, height: 700, channels: 4, background: "#ffffff" } }, left: 250, top: 89 }]).png().toBuffer();
  await saveAsset(db, { key: "wordmark", tone: "DARK_ON_LIGHT", bytes: dark });
  await saveAsset(db, { key: "wordmark", tone: "LIGHT_ON_DARK", bytes: light });
  await db.supplier.create({ data: { code: "printify", name: "Printify", enabled: true, connectionStatus: "CONNECTED" } });
}

describe("SMASH Originals pipeline (fake Printify)", () => {
  it("does nothing until the brand style is approved", async () => {
    await seedBrand();
    const f = fakePrintify();
    const r = await runOriginals(db, f.adapter, { now: new Date("2026-12-13T18:00:00Z") });
    expect(r.blocked).toMatch(/not approved/);
    expect(f.calls).toHaveLength(0);
  });

  it("uploads the logo once, makes real products per colour group, publishes and imports them", async () => {
    await seedBrand();
    await approveStyle(db, true);
    const f = fakePrintify();
    const r = await runOriginals(db, f.adapter, { now: new Date("2026-12-13T18:00:00Z") });
    expect(r.notes.every((n) => /no matching Printify blueprint/.test(n))).toBe(true); // this fake catalogue has only a tee and a mug
    const jobs = await db.originalsJob.findMany({ orderBy: { createdAt: "asc" } });
    expect(jobs.map((j) => `${j.target}:${j.tone}:${j.stage}`).sort()).toEqual(["mug:DARK_ON_LIGHT:IMPORTED", "tee:DARK_ON_LIGHT:IMPORTED", "tee:LIGHT_ON_DARK:IMPORTED"]);
    expect(jobs.find((j) => j.target === "tee")!.providerId).toBe(29); // US provider chosen over a cheaper overseas one
    expect(f.calls.filter((c) => c.url.pathname === "/v1/uploads/images.json")).toHaveLength(2); // one per logo tone, reused by the mug
    const createTee = f.calls.find((c) => c.method === "POST" && c.url.pathname === "/v1/shops/77/products.json" && (c.body as { blueprint_id: number }).blueprint_id === 12)!;
    const area = (createTee.body as { print_areas: { placeholders: { position: string; images: { scale: number }[] }[] }[] }).print_areas[0];
    expect(area.placeholders[0]).toMatchObject({ position: "front" });
    expect(area.placeholders[0].images[0].scale).toBeLessThanOrEqual(0.72);
    expect(f.calls.some((c) => c.url.pathname.endsWith("/publishing_succeeded.json"))).toBe(true);
    const originals = await db.product.findMany({ where: { category: { slug: "smash-originals" } } });
    expect(originals).toHaveLength(3);
    expect(originals.every((p) => p.brand === "SMASH")).toBe(true);

    // A second run creates nothing new and changes nothing.
    const again = await runOriginals(db, f.adapter, { now: new Date("2026-12-13T19:00:00Z") });
    expect(again.planned + again.advanced).toBe(0);
    expect(Object.keys(f.products)).toHaveLength(3);
  });

  it("retries a failed creation without making a duplicate", async () => {
    await seedBrand();
    await approveStyle(db, true);
    const f = fakePrintify({ failCreateOnce: true });
    const first = await runOriginals(db, f.adapter, { now: new Date("2026-12-13T18:00:00Z") });
    expect(first.notes.join(" ")).toMatch(/temporarily unavailable/);
    await runOriginals(db, f.adapter, { now: new Date("2026-12-13T18:05:00Z") });
    expect((await db.originalsJob.findMany()).every((j) => j.stage === "IMPORTED")).toBe(true);
    expect(Object.keys(f.products)).toHaveLength(3);
  });

  it("respects the daily allowance", async () => {
    await seedBrand();
    await approveStyle(db, true);
    await db.brandSettings.update({ where: { id: "brand" }, data: { originalsPerDay: 1 } });
    const f = fakePrintify();
    const r = await runOriginals(db, f.adapter, { now: new Date("2026-12-13T18:00:00Z") });
    expect(r.planned).toBe(1);
  });

  it("turns an uploaded one-colour logo into transparent light and dark print files and resets approval", async () => {
    await seedBrand();
    await approveStyle(db, true);
    const res = await ingestUpload(db, await png(2000, 800, "#ffffff", "#15133d"));
    expect(res.saved).toEqual(["original", "DARK_ON_LIGHT", "LIGHT_ON_DARK"]);
    expect(res.notes.join(" ")).toMatch(/background/);
    const light = await db.brandAsset.findFirstOrThrow({ where: { key: "upload", tone: "LIGHT_ON_DARK", active: true } });
    expect(light.format).toBe("png");
  });
});
