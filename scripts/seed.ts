// Seeds the dev database with sandbox (MOCK) products through the real import pipeline.
// Usage: npx tsx scripts/seed.ts [count]
import { PrismaClient } from "@prisma/client";
import { importFromSupplier } from "../src/lib/automation/import";
import { MockSupplier } from "../src/lib/supplier/mock/adapter";
import { mockCatalog } from "../src/lib/supplier/mock/catalog";
import { mockComplianceCatalog } from "../src/lib/supplier/mock/compliance-catalog";
import { seedTaxonomy } from "../src/lib/catalog/seed-taxonomy";

async function main() {
  const count = Number(process.argv[2] ?? 300);
  const db = new PrismaClient();
  await db.controlSettings.upsert({ where: { id: "singleton" }, update: {}, create: {} });
  // Departments first, so supplier categories map to the real taxonomy. Sandbox compliance items follow the main sandbox catalogue.
  await seedTaxonomy(db);
  // Reset the sandbox compliance items, so browser tests that clear a hold or map a category can run again.
  // Only sandbox rows (mock supplier) are touched: products titled "(Sandbox C..)" with no orders, and the mock supplier's
  // "Miscellaneous" category mapping.
  await db.product.deleteMany({ where: { title: { contains: "(Sandbox C" }, orderItems: { none: {} }, listings: { every: { supplier: { code: "mock" } } } } });
  await db.categoryMapping.deleteMany({ where: { supplierCode: "mock", sourceKey: "miscellaneous" } });
  const report = await importFromSupplier(db, new MockSupplier([...mockCatalog(count), ...mockComplianceCatalog()]), {
    keywords: [""], pagesPerKeyword: Math.ceil((count + 15) / 50), pageSize: 50,
  });
  console.log(JSON.stringify({ ...report, errors: report.errors.length }, null, 2));
  await db.$disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
