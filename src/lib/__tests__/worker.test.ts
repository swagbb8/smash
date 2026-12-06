import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { runJob } from "../automation/cycle";
import { importFromSupplier } from "../automation/import";
import type { SupplierAdapter } from "../supplier/types";

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "AuditLog","SupplierVariant","SupplierListing","Variant","Product","Category","Supplier" RESTART IDENTITY CASCADE`);
});

/** Adapter with 137 products across pages of 50: proves no product cap. */
function pagedAdapter(total: number): SupplierAdapter {
  const all = Array.from({ length: total }, (_, i) => ({
    externalId: `P${i}`, title: `Product number ${i} unique${i}`, description: "", imageUrls: ["https://img.example.com/i.jpg"],
    sellPriceCents: 1000, variants: [{ externalVariantId: `P${i}`, optionLabel: "Standard", costCents: 1000, stock: 5, weightGrams: 300 }],
    restricted: false, recalled: false,
  }));
  return {
    code: "paged", name: "Paged", supportsNeutralPackaging: false,
    async searchProducts({ page, pageSize }: { page: number; pageSize: number }) { return all.slice((page - 1) * pageSize, page * pageSize) as never; },
    async getProduct(id: string) { return (all.find((p) => p.externalId === id) ?? null) as never; },
    async getFreight() { return [{ method: "std", costCents: 500, days: 5 }] as never; },
    async createOrder() { throw new Error("not used"); },
    async getTracking() { return null; },
    async cancelOrder() {},
  } as unknown as SupplierAdapter;
}

describe("automated import has no product cap", () => {
  it("reads every page until the supplier runs out", async () => {
    const report = await importFromSupplier(db, pagedAdapter(137), { pageSize: 50 });
    expect(report.scanned).toBe(137);
  });
  it("stops at the time budget and reports that it will resume", async () => {
    const report = await importFromSupplier(db, pagedAdapter(137), { pageSize: 50, deadline: Date.now() - 1 });
    expect(report.scanned).toBe(0);
    expect(report.errors[0].message).toContain("time budget");
  });
});

describe("background jobs", () => {
  it("refuse to run during emergency shutdown", async () => {
    await db.controlSettings.upsert({ where: { id: "singleton" }, update: { emergencyShutdown: true }, create: { id: "singleton", emergencyShutdown: true } });
    const r = await runJob("sync");
    expect(r).toMatchObject({ skipped: "emergency shutdown active" });
    await db.controlSettings.update({ where: { id: "singleton" }, data: { emergencyShutdown: false } });
  });
  it("record each run in the audit log", async () => {
    await runJob("tracking");
    const logs = await db.auditLog.findMany({ where: { actor: "worker" } });
    expect(logs.map((l) => l.action)).toContain("job.tracking");
  });
});

describe("interrupted imports resume without duplicates", () => {
  it("a run that dies mid-catalogue is completed by the next run", async () => {
    const healthy = pagedAdapter(137);
    let calls = 0;
    const flaky: SupplierAdapter = {
      ...healthy,
      searchProducts: async (q: { page: number; pageSize: number }) => {
        if (++calls > 1 && q.page >= 2) throw new Error("connection reset");
        return healthy.searchProducts(q);
      },
    } as SupplierAdapter;
    const first = await importFromSupplier(db, flaky, { pageSize: 50 });
    expect(first.scanned).toBe(50);
    expect(first.errors[0].message).toContain("search failed");

    const second = await importFromSupplier(db, healthy, { pageSize: 50 });
    expect(second.errors).toEqual([]);
    const products = await db.product.count();
    expect(products).toBe(137);
    const listings = await db.supplierListing.count();
    expect(listings).toBe(137);
  });
});
