import { PrismaClient } from "@prisma/client";
import { PrismaNeon } from "@prisma/adapter-neon";
import { neonConfig } from "@neondatabase/serverless";
import ws from "ws";
neonConfig.webSocketConstructor = ws;
const db = new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL! }) } as never);
async function main() {
  const rows = await db.$queryRawUnsafe<{ title: string; cat: string; ik: string | null; status: string }[]>(`
    WITH RECURSIVE up AS (SELECT c.id, c.id AS start, c."parentId", c.slug, c."ingestibleKind" FROM "Category" c
      UNION ALL SELECT p.id, up.start, p."parentId", p.slug, p."ingestibleKind" FROM up JOIN "Category" p ON p.id = up."parentId")
    SELECT pr.title, top.slug cat, pr."ingestibleKind" ik, pr."complianceStatus"::text status FROM "Product" pr JOIN up top ON top.start = pr."categoryId" AND top."parentId" IS NULL
    WHERE pr.published AND top.slug IN ('supplements','groceries','energy-drinks')`);
  console.log(JSON.stringify(rows));
  const hc = await db.$queryRawUnsafe<{ title: string; status: string }[]>(`SELECT p.title, p."complianceStatus"::text status FROM "SupplierListing" l JOIN "Product" p ON p.id=l."productId" WHERE l."supplierCategory" ILIKE '%Health Care Products%' AND p.published`);
  console.log(JSON.stringify(hc.map((r) => r.title.slice(0, 70) + " [" + r.status + "]")));
  await db.$disconnect();
}
main();
