import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { oldestFirst } from "../automation/keyword-order";
import { importFromSupplier } from "../automation/import";
import { MockSupplier } from "../supplier/mock/adapter";

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => { await db.$executeRawUnsafe(`TRUNCATE "DiscoveryCursor","SupplierListing","Product" RESTART IDENTITY CASCADE`); });

describe("nightly import order", () => {
  it("puts never-visited keywords first, then the longest-ago visited", async () => {
    await db.discoveryCursor.create({ data: { supplier: "cj", keyword: "b", updatedAt: new Date("2026-12-01") } });
    await db.discoveryCursor.create({ data: { supplier: "cj", keyword: "a", updatedAt: new Date("2026-12-05") } });
    expect(await oldestFirst(db, "cj", ["a", "b", "c", "d"])).toEqual(["c", "d", "b", "a"]);
  });

  it("reads one page further per visit when resuming", async () => {
    const supplier = new MockSupplier();
    await db.supplier.upsert({ where: { code: supplier.code }, update: {}, create: { code: supplier.code, name: "Mock", kind: "MOCK", connectionStatus: "CONNECTED", enabled: true } });
    const pages: number[] = [];
    const spy = { ...supplier, code: supplier.code, searchProducts: async (q: { page: number }) => { pages.push(q.page); return q.page < 6 ? [{ externalId: `x${q.page}`, title: "x", imageUrls: [] }] : []; }, getProduct: async () => null } as unknown as MockSupplier;
    await db.discoveryCursor.create({ data: { supplier: supplier.code, keyword: "category:X", nextPage: 3 } });
    await importFromSupplier(db, spy, { keywords: ["category:X"], resume: true, pagesPerVisit: 1 });
    expect(pages).toEqual([3]);
  });

  it("stops before the database storage cap", async () => {
    const supplier = new MockSupplier();
    await db.supplier.upsert({ where: { code: supplier.code }, update: {}, create: { code: supplier.code, name: "Mock", kind: "MOCK", connectionStatus: "CONNECTED", enabled: true } });
    let searched = 0;
    const spy = { ...supplier, code: supplier.code, searchProducts: async () => { searched++; return []; } } as unknown as MockSupplier;
    const r = await importFromSupplier(db, spy, { keywords: ["a"], maxDatabaseBytes: 1 });
    expect(searched).toBe(0);
    expect(r.errors[0].message).toMatch(/storage cap/);
  });

  it("skips products checked recently instead of asking the supplier again", async () => {
    const supplier = new MockSupplier();
    const row = await db.supplier.upsert({ where: { code: supplier.code }, update: {}, create: { code: supplier.code, name: "Mock", kind: "MOCK", connectionStatus: "CONNECTED", enabled: true } });
    const p = await db.product.create({ data: { slug: "seen", title: "Seen", dedupeKey: "seen" } });
    await db.supplierListing.create({ data: { productId: p.id, supplierId: row.id, externalId: "SEEN", status: "PUBLISHED", lastCheckedAt: new Date() } });
    const looked: string[] = [];
    let served = false;
    const spy = { ...supplier, code: supplier.code,
      searchProducts: async () => { if (served) return []; served = true; return [{ externalId: "SEEN", title: "Seen", imageUrls: [] }, { externalId: "NEW", title: "New", imageUrls: [] }]; },
      getProduct: async (id: string) => { looked.push(id); return null; } } as unknown as MockSupplier;
    const r = await importFromSupplier(db, spy, { keywords: ["a"], skipCheckedWithinMs: 86_400_000 });
    expect(looked).toEqual(["NEW"]);
    expect(r.skippedRecent).toBe(1);
  });
});
