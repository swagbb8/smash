import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { DEFAULT_POLICY, getPricingPolicy, savePricingPolicy, validatePolicy, type PricingPolicy } from "../commerce/policy";
import { guardedRetailCents, minimumProfitRetailCents, policyProfitCents } from "../commerce/pricing";
import { repriceCatalog } from "../automation/reprice";
import { runJob } from "../automation/cycle";

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "PriceChange","OrderProfit","OrderEvent","SupplierOrder","OrderItem","Order","SupplierVariant","SupplierListing","Variant","Product","Supplier","AuditLog","PricingPolicy" RESTART IDENTITY CASCADE`);
  await db.$disconnect();
});
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "PriceChange","OrderProfit","OrderEvent","SupplierOrder","OrderItem","Order","SupplierVariant","SupplierListing","Variant","Product","Supplier","AuditLog","PricingPolicy" RESTART IDENTITY CASCADE`);
});

const LOW_MARGIN: PricingPolicy = { ...DEFAULT_POLICY, targetMarginRate: 0.05 };

describe("minimum-profit floor", () => {
  it("never prices below the minimum profit as cost and freight rise", () => {
    const policies = [DEFAULT_POLICY, LOW_MARGIN, { ...DEFAULT_POLICY, targetMarginRate: 0.02, advertisingRate: 0.08, refundAllowanceRate: 0.03 }];
    for (const p of policies) {
      let previous = 0;
      for (let cost = 50; cost <= 30_000; cost += 350) {
        for (const ship of [0, 300, 1200]) {
          const g = guardedRetailCents(p, cost, ship);
          expect(policyProfitCents(p, g.retailCents, cost, ship)).toBeGreaterThanOrEqual(p.minProfitCents);
          expect(g.retailCents % 100).toBe(99);
          expect(g.retailCents).toBeGreaterThanOrEqual(g.baseCents);
          if (ship === 0) {
            // A dearer product never gets a cheaper price.
            expect(g.retailCents).toBeGreaterThanOrEqual(previous);
            previous = g.retailCents;
          }
        }
      }
    }
  });

  it("raises the price to the floor when the margin target alone would leave too little profit", () => {
    const g = guardedRetailCents(LOW_MARGIN, 500, 200);
    expect(g.baseCents).toBe(899);
    expect(g.floorCents).toBe(1199);
    expect(g.retailCents).toBe(1199);
    expect(g.floorApplied).toBe(true);
    expect(policyProfitCents(LOW_MARGIN, g.retailCents, 500, 200)).toBeGreaterThanOrEqual(300);
  });

  it("leaves the margin-target price alone when it already clears the floor", () => {
    const g = guardedRetailCents(DEFAULT_POLICY, 1000, 400);
    expect(g.floorApplied).toBe(false);
    expect(g.retailCents).toBe(g.baseCents);
  });

  it("finds the lowest .99 price that meets the floor", () => {
    const floor = minimumProfitRetailCents(LOW_MARGIN, 300, 500, 200);
    expect(policyProfitCents(LOW_MARGIN, floor, 500, 200)).toBeGreaterThanOrEqual(300);
    expect(policyProfitCents(LOW_MARGIN, floor - 100, 500, 200)).toBeLessThan(300);
  });
});

describe("pricing policy validation", () => {
  it("accepts the defaults and rejects policies that cannot price a product", () => {
    expect(validatePolicy(DEFAULT_POLICY)).toEqual([]);
    expect(validatePolicy({ ...DEFAULT_POLICY, targetMarginRate: 0.95 }).join(" ")).toContain("less than 100%");
    expect(validatePolicy({ ...DEFAULT_POLICY, paymentFeeRate: -0.01 }).length).toBeGreaterThan(0);
    expect(validatePolicy({ ...DEFAULT_POLICY, minProfitCents: 3.5 }).join(" ")).toContain("whole number of cents");
    expect(validatePolicy({ ...DEFAULT_POLICY, maxDeliveryDays: 0 }).join(" ")).toContain("delivery days");
  });

  it("stores the policy once and refuses to save an invalid one", async () => {
    expect(await getPricingPolicy(db)).toEqual(DEFAULT_POLICY);
    await expect(savePricingPolicy(db, { ...DEFAULT_POLICY, targetMarginRate: 0.95 })).rejects.toThrow("less than 100%");
    expect(await getPricingPolicy(db)).toEqual(DEFAULT_POLICY);
    const saved = await savePricingPolicy(db, { ...DEFAULT_POLICY, minProfitCents: 450 });
    expect(saved.minProfitCents).toBe(450);
    expect((await getPricingPolicy(db)).minProfitCents).toBe(450);
  });
});

// ---------- database: the repricing job ----------

let seq = 0;
async function publishedVariant(opts: { costCents: number; shippingCents: number; priceCents: number; stock?: number }) {
  seq++;
  const supplier = await db.supplier.upsert({ where: { code: "mock" }, update: { enabled: true }, create: { code: "mock", name: "Mock", enabled: true } });
  const product = await db.product.create({
    data: { slug: `p-${seq}`, title: `Product ${seq}`, dedupeKey: `test|p${seq}`, imageUrls: ["https://img.example.com/a.jpg"], published: true },
  });
  const variant = await db.variant.create({
    data: { productId: product.id, sku: `SKU-${seq}`, optionLabel: "Standard", priceCents: opts.priceCents, available: true },
  });
  const listing = await db.supplierListing.create({
    data: {
      supplierId: supplier.id, productId: product.id, externalId: `ext-${seq}`, status: "PUBLISHED",
      costCents: opts.costCents, shippingCents: opts.shippingCents,
      variants: { create: [{ variantId: variant.id, externalVariantId: `v-${seq}`, costCents: opts.costCents, stock: opts.stock ?? 10 }] },
    },
  });
  return { product, variant, listing, supplierVariantId: (await db.supplierVariant.findFirstOrThrow({ where: { listingId: listing.id } })).id };
}

describe("repricing job", () => {
  it("records a PriceChange when cost rises beyond the tolerance, and the price stays above the floor", async () => {
    const { variant, supplierVariantId, listing } = await publishedVariant({ costCents: 1000, shippingCents: 400, priceCents: 0 });
    const first = guardedRetailCents(DEFAULT_POLICY, 1000, 400).retailCents;
    await db.variant.update({ where: { id: variant.id }, data: { priceCents: first } });

    expect((await repriceCatalog(db)).unchanged).toBe(1);
    expect(await db.priceChange.count()).toBe(0);

    await db.supplierVariant.update({ where: { id: supplierVariantId }, data: { costCents: 4000 } });
    const report = await repriceCatalog(db);
    expect(report).toMatchObject({ repriced: 1, auditedChanges: 1, errors: [] });

    const next = guardedRetailCents(DEFAULT_POLICY, 4000, 400).retailCents;
    const after = await db.variant.findUniqueOrThrow({ where: { id: variant.id } });
    expect(after.priceCents).toBe(next);
    expect(after.priceCents).toBeGreaterThan(first);
    expect(policyProfitCents(DEFAULT_POLICY, after.priceCents, 4000, listing.shippingCents)).toBeGreaterThanOrEqual(DEFAULT_POLICY.minProfitCents);

    const audit = await db.priceChange.findMany({ where: { variantId: variant.id } });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ oldPriceCents: first, newPriceCents: next, supplierCostCents: 4000, shippingCents: 400 });
  });

  it("never leaves a price below the floor when the margin target would, and flags the floor in the audit row", async () => {
    await savePricingPolicy(db, LOW_MARGIN);
    const { variant, supplierVariantId } = await publishedVariant({ costCents: 300, shippingCents: 200, priceCents: 999 });
    await db.supplierVariant.update({ where: { id: supplierVariantId }, data: { costCents: 500 } });
    await repriceCatalog(db);
    const after = await db.variant.findUniqueOrThrow({ where: { id: variant.id } });
    expect(after.priceCents).toBe(guardedRetailCents(LOW_MARGIN, 500, 200).retailCents);
    expect(policyProfitCents(LOW_MARGIN, after.priceCents, 500, 200)).toBeGreaterThanOrEqual(LOW_MARGIN.minProfitCents);
    const audit = await db.priceChange.findFirstOrThrow({ where: { variantId: variant.id } });
    expect(audit.floorApplied).toBe(true);
    expect(audit.reason).toBe("MIN_PROFIT_FLOOR");
  });

  it("applies small moves without writing an audit row", async () => {
    const { variant } = await publishedVariant({ costCents: 1000, shippingCents: 400, priceCents: 0 });
    const target = guardedRetailCents(DEFAULT_POLICY, 1000, 400).retailCents;
    await db.variant.update({ where: { id: variant.id }, data: { priceCents: target - 20 } }); // 20 cents, within the 50-cent tolerance
    const report = await repriceCatalog(db);
    expect(report).toMatchObject({ repriced: 1, auditedChanges: 0 });
    expect((await db.variant.findUniqueOrThrow({ where: { id: variant.id } })).priceCents).toBe(target);
    expect(await db.priceChange.count()).toBe(0);
  });

  it("skips a variant with no in-stock supplier cost and reports it", async () => {
    const { variant } = await publishedVariant({ costCents: 1000, shippingCents: 400, priceCents: 1999, stock: 0 });
    const report = await repriceCatalog(db);
    expect(report.skippedNoSupplier).toBe(1);
    expect((await db.variant.findUniqueOrThrow({ where: { id: variant.id } })).priceCents).toBe(1999);
  });

  it("runs as the reprice job and writes an audit log entry", async () => {
    await publishedVariant({ costCents: 1000, shippingCents: 400, priceCents: 1999 });
    const r = await runJob("reprice");
    expect(r).toMatchObject({ job: "reprice" });
    const logs = await db.auditLog.findMany({ where: { actor: "worker", action: "job.reprice" } });
    expect(logs).toHaveLength(1);
  });
});
