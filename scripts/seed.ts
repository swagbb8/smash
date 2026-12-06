// Seeds the dev database with sandbox (MOCK) products through the real import pipeline.
// Usage: npx tsx scripts/seed.ts [count]
import { PrismaClient } from "@prisma/client";
import { importFromSupplier } from "../src/lib/automation/import";
import { MockSupplier } from "../src/lib/supplier/mock/adapter";
import { mockCatalog } from "../src/lib/supplier/mock/catalog";

async function main() {
  const count = Number(process.argv[2] ?? 300);
  const db = new PrismaClient();
  await db.controlSettings.upsert({ where: { id: "singleton" }, update: {}, create: {} });
  const report = await importFromSupplier(db, new MockSupplier(mockCatalog(count)), {
    keywords: [""], pagesPerKeyword: Math.ceil(count / 50), pageSize: 50,
  });
  console.log(JSON.stringify({ ...report, errors: report.errors.length }, null, 2));
  await db.$disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
