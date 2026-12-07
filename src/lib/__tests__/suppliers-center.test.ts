import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { parsePrice, parseStock, parseFeed, rowsToProducts, GenericFeedAdapter, type FeedMapping } from "../supplier/feed/adapter";
import { FEED_PRESETS, feedColumns, mappingFromForm, previewFeed, validateMapping } from "../supplier/feed/mapping";
import { honestStatus, saveCredentials, testConnection, setEnabled, runImport, connectionViews, buildAdapterFor } from "../supplier/connections";
import { SUPPLIER_DEFINITIONS } from "../supplier/definitions";
import type { SupplierAdapter, CatalogPage, SupplierProductDetail } from "../supplier/types";
import { importFromSupplier } from "../automation/import";
import { printful, scriptedFetch } from "./fixtures/suppliers";

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "WebhookEvent","OrderEvent","SupplierOrder","OrderItem","Order","SupplierVariant","SupplierListing","Variant","Product","Category","SupplierReliability","Supplier","AuditLog" RESTART IDENTITY CASCADE`);
});

describe("generic feed: parsing and mapping", () => {
  it("parses prices and stock in many shapes; unknown stock text is never treated as available", () => {
    expect(parsePrice("12.50 USD")).toBe(12.5);
    expect(parsePrice("$1,299.00")).toBe(1299);
    expect(parsePrice("12,50", true)).toBe(12.5);
    expect(parsePrice("1.299,00", true)).toBe(1299);
    expect(Number.isNaN(parsePrice("n/a"))).toBe(true);
    expect([parseStock("12"), parseStock("in stock"), parseStock("out of stock"), parseStock("maybe"), parseStock("", 5)]).toEqual([12, 999, 0, 0, 5]);
  });
  it("groups rows into variants, splits several images, applies multiplier", () => {
    const csv = "handle,sku,title,color,size,price,qty,img\nh1,A,Tee,Red,S,10,5,https://i.example.com/1.jpg|https://i.example.com/2.jpg\nh1,B,Tee,Red,M,11,0,https://i.example.com/2.jpg\nh2,C,Cap,,,5,3,http://insecure/3.jpg";
    const m: FeedMapping = { format: "csv", idField: "sku", titleField: "title", priceField: "price", stockField: "qty", imageField: "img", groupField: "handle", optionFields: ["color", "size"], skuField: "sku", priceMultiplier: 2 };
    const { products } = rowsToProducts(parseFeed(csv, m), m);
    expect(products).toHaveLength(2);
    expect(products[0].externalId).toBe("h1");
    expect(products[0].variants.map((v) => [v.optionLabel, v.costCents, v.stock])).toEqual([["Red / S", 2000, 5], ["Red / M", 2200, 0]]);
    expect(products[0].imageUrls).toEqual(["https://i.example.com/1.jpg", "https://i.example.com/2.jpg"]);
    expect(products[1].imageUrls).toEqual([]); // non-https dropped
  });
  it("reads a Google-Merchant style XML preset and rejects DOCTYPE feeds", () => {
    const xml = `<rss><channel><item><g:id>1</g:id><title>Bottle</title><g:price>9.99 USD</g:price><g:availability>in stock</g:availability><g:image_link>https://i.example.com/b.jpg</g:image_link></item></channel></rss>`;
    const m = FEED_PRESETS["google-merchant-xml"].mapping;
    const { products } = rowsToProducts(parseFeed(xml, m), m);
    expect(products[0]).toMatchObject({ externalId: "1", title: "Bottle" });
    expect(products[0].variants[0]).toMatchObject({ costCents: 999, stock: 999 });
    expect(() => parseFeed(`<!DOCTYPE x [<!ENTITY a "b">]>${xml}`, m)).toThrow();
  });
  it("validates mappings, builds them from the form, and previews with column warnings", () => {
    expect(validateMapping({ format: "csv" })).toContain("idField is required");
    expect(validateMapping({ format: "xml", idField: "a", titleField: "b", priceField: "c" })[0]).toContain("XML");
    const m = mappingFromForm({ format: "csv", idField: "sku", titleField: "name", priceField: "cost", stockField: "qty", optionFields: "color, size", shippingUsd: "4.5" });
    expect(m).toMatchObject({ optionFields: ["color", "size"], shippingUsd: 4.5 });
    expect(() => mappingFromForm({ format: "csv", idField: "sku" })).toThrow();
    const csv = "sku,name,cost,qty\nA,Thing,2.5,4\nB,,1,1";
    expect(feedColumns(csv, "csv")).toEqual(["sku", "name", "cost", "qty"]);
    const pv = previewFeed(csv, { ...m, imageField: "missing" });
    expect(pv).toMatchObject({ rowCount: 2, validProducts: 1, skippedRows: 1 });
    expect(pv.problems.join()).toContain('"missing"');
  });
  it("pages through the feed with a resumable cursor and offers an owner flat shipping estimate only when set", async () => {
    const csv = ["sku,name,cost,qty", ...Array.from({ length: 5 }, (_, i) => `S${i},Item ${i},3,2`)].join("\n");
    const f = (async () => new Response(csv)) as never;
    const m: FeedMapping = { format: "csv", idField: "sku", titleField: "name", priceField: "cost", stockField: "qty", shippingUsd: 3 };
    const a = new GenericFeedAdapter("feed", "F", "https://feeds.example.com/a.csv", m, undefined, f);
    const p1 = await a.listCatalogPage(null, 2);
    expect(p1.items).toHaveLength(2);
    const p2 = await a.listCatalogPage(p1.nextCursor, 2);
    const p3 = await a.listCatalogPage(p2.nextCursor, 2);
    expect(p3.nextCursor).toBeNull();
    expect(p3.items).toHaveLength(1);
    expect((await a.getFreight({ destinationCountry: "US", items: [] }))[0].costCents).toBe(300);
    const none = new GenericFeedAdapter("feed", "F", "https://feeds.example.com/a.csv", { ...m, shippingUsd: undefined }, undefined, f);
    expect(await none.getFreight({ destinationCountry: "US", items: [] })).toEqual([]);
  });
});

describe("connection center: honest status and registration", () => {
  it("maps stored state to honest labels", () => {
    expect(honestStatus("NOT_CONFIGURED", "API")).toBe("Not connected");
    expect(honestStatus("CREDENTIALS_SAVED", "API")).toBe("Connected-untested");
    expect(honestStatus("CONNECTED", "API")).toBe("Verified");
    expect(honestStatus("ERROR", "API")).toBe("Test failed");
  });
  it("registers every definition with a unique code, signup link or reason, and never claims a planned supplier is built", () => {
    const codes = SUPPLIER_DEFINITIONS.map((d) => d.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const d of SUPPLIER_DEFINITIONS.filter((x) => x.adapter === "built")) {
      expect(d.registrationUrl, d.code).toMatch(/^https:/);
      expect(d.docsUrl, d.code).toMatch(/^https:/);
      expect(d.implementation, d.code).toBe("docs-fixtures");
      expect(d.credentials.some((c) => c.secret), d.code).toBe(true);
    }
    for (const d of SUPPLIER_DEFINITIONS.filter((x) => x.adapter === "planned")) expect(d.implementation ?? "none").toBe("none");
    for (const c of ["printful", "printify", "bigbuy", "supliful"]) expect(SUPPLIER_DEFINITIONS.find((d) => d.code === c)!.adapter).toBe("built");
  });
  it("stores Printful credentials encrypted; saved-but-untested is not Verified; a real probe flips it; a bad token is Test failed", async () => {
    await saveCredentials(db, "printful", { token: "pf-secret-token-123456" });
    const row = await db.supplier.findUniqueOrThrow({ where: { code: "printful" } });
    expect(row.encryptedCredentials).not.toContain("pf-secret");
    let v = (await connectionViews(db)).find((x) => x.code === "printful")!;
    expect(v.status).toBe("Connected-untested");
    expect(JSON.stringify(v)).not.toContain("pf-secret");
    await expect(setEnabled(db, "printful", true)).rejects.toThrow("connection test");

    const bad = scriptedFetch([["GET /store/products", { status: 401, body: printful.unauthorized }]]);
    expect((await testConnection(db, "printful", bad.fn)).ok).toBe(false);
    expect((await connectionViews(db)).find((x) => x.code === "printful")!.status).toBe("Test failed");

    const good = scriptedFetch([["GET /store/products", { body: printful.list }]]);
    expect((await testConnection(db, "printful", good.fn)).ok).toBe(true);
    v = (await connectionViews(db)).find((x) => x.code === "printful")!;
    expect(v.status).toBe("Verified");
    expect(good.calls.every((c) => c.method === "GET")).toBe(true); // a test never creates anything
    expect(good.calls[0].headers.Authorization).toBe("Bearer pf-secret-token-123456");
  });
  it("planned suppliers cannot be tested or built, and BigBuy needs a positive FX rate", async () => {
    expect((await testConnection(db, "spocket")).ok).toBe(false);
    expect(await buildAdapterFor(db, "spocket")).toBeNull();
    await expect(saveCredentials(db, "bigbuy", { apiKey: "k", fxRate: "0" })).rejects.toThrow("rate");
    await saveCredentials(db, "bigbuy", { apiKey: "k", fxRate: "1.08" });
    expect((await buildAdapterFor(db, "bigbuy"))?.code).toBe("bigbuy");
  });
});

function fakeCatalog(n: number, failPageOnce?: number): SupplierAdapter & { pageCalls: string[] } {
  let failed = false;
  const pageCalls: string[] = [];
  const detail = (i: number): SupplierProductDetail => ({
    externalId: `X${i}`, title: `Gadget number ${i} deluxe`, description: "d", imageUrls: ["https://img.example.com/x.jpg"], brand: "Acme",
    sellPriceCents: 1000, variants: [{ externalVariantId: `X${i}-v`, optionLabel: "Std", costCents: 500, stock: 10 }],
  });
  return {
    code: "fakecat", name: "Fake", supportsNeutralPackaging: false, pageCalls,
    async searchProducts() { return []; }, async getProduct() { return null; },
    async getFreight() { return [{ method: "s", costCents: 100, maxDays: 5 }]; },
    async createOrder() { throw new Error("no"); }, async getTracking() { return null; }, async cancelOrder() {},
    async listCatalogPage(cursor: string | null, size: number): Promise<CatalogPage> {
      pageCalls.push(cursor ?? "start");
      const start = cursor ? Number(cursor) : 0;
      if (failPageOnce !== undefined && start === failPageOnce && !failed) { failed = true; throw new Error("rate limited"); }
      const items = Array.from({ length: Math.min(size, n - start) }, (_, i) => detail(start + i));
      return { items, nextCursor: start + size >= n ? null : String(start + size) };
    },
  };
}

describe("uncapped, resumable catalogue import", () => {
  it("imports every page of a large cursor catalogue (no product cap)", async () => {
    const a = fakeCatalog(230);
    const r = await importFromSupplier(db, a, { pageSize: 50 });
    expect(r.scanned).toBe(230);
    expect(await db.supplierListing.count()).toBe(230);
  });
  it("resumes from the saved cursor after a failure instead of starting over", async () => {
    await db.supplier.create({ data: { code: "fakecat", name: "Fake", enabled: true } });
    const a = fakeCatalog(120, 50);
    const saved: (string | null)[] = [];
    const onCursor = async (c: string | null) => { saved.push(c); await db.supplier.update({ where: { code: "fakecat" }, data: { importCursor: c } }); };
    const r1 = await importFromSupplier(db, a, { pageSize: 50, onCursor });
    expect(r1.errors[0].message).toContain("resumes from the saved cursor");
    expect(await db.supplierListing.count()).toBe(50);
    expect((await db.supplier.findUniqueOrThrow({ where: { code: "fakecat" } })).importCursor).toBe("50");
    const row = await db.supplier.findUniqueOrThrow({ where: { code: "fakecat" } });
    const r2 = await importFromSupplier(db, a, { pageSize: 50, startCursor: row.importCursor, onCursor });
    expect(r2.errors).toHaveLength(0);
    expect(await db.supplierListing.count()).toBe(120);
    expect(a.pageCalls.filter((c) => c === "start")).toHaveLength(1); // page 0 was not re-read
    expect((await db.supplier.findUniqueOrThrow({ where: { code: "fakecat" } })).importCursor).toBeNull();
  });
  it("runImport on a Printful fixture publishes listings end to end and clears the cursor", async () => {
    await saveCredentials(db, "printful", { token: "tok" });
    const routes: Parameters<typeof scriptedFetch>[0] = [
      ["GET /store/products/13", { body: printful.product13 }], ["GET /store/products/14", { body: printful.product14 }],
      ["GET /store/products", (c) => ({ body: c.url.searchParams.get("offset") === "0" ? { ...printful.list, paging: { total: 2, offset: 0, limit: 100 }, result: [...printful.list.result, ...printful.list2.result] } : { code: 200, result: [], paging: { total: 2, offset: 2, limit: 100 } } })],
      ["GET /products/71", { body: printful.catalog71 }], ["GET /products/19", { body: printful.catalog19 }],
      ["POST /shipping/rates", { body: printful.rates }],
    ];
    const { fn } = scriptedFetch(routes);
    await testConnection(db, "printful", scriptedFetch([["GET /store/products", { body: printful.list }]]).fn);
    await setEnabled(db, "printful", true);
    const r = await runImport(db, "printful", fn);
    expect(r.scanned).toBe(2);
    const row = await db.supplier.findUniqueOrThrow({ where: { code: "printful" } });
    expect(row.importCursor).toBeNull();
    expect(row.lastImportSummary).toContain("scanned 2");
  });
});
