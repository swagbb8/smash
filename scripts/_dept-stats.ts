import { PrismaClient } from "@prisma/client";
import { PrismaNeon } from "@prisma/adapter-neon";
import { neonConfig } from "@neondatabase/serverless";
import ws from "ws";
neonConfig.webSocketConstructor = ws;
const db = new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL! }) } as never);
async function main() {
  const rows = await db.$queryRawUnsafe<{ dept: string | null; n: number }[]>(`
    WITH RECURSIVE up AS (
      SELECT c.id, c.id AS start, c."parentId", c.slug FROM "Category" c
      UNION ALL SELECT p.id, up.start, p."parentId", p.slug FROM up JOIN "Category" p ON p.id = up."parentId")
    SELECT top.slug AS dept, count(*)::int n FROM "Product" pr
    LEFT JOIN up top ON top.start = pr."categoryId" AND top."parentId" IS NULL
    WHERE pr.published GROUP BY top.slug ORDER BY n DESC`);
  console.log(JSON.stringify(rows));
  const unmapped = await db.$queryRawUnsafe<{ c: string | null; n: number }[]>(`SELECT l."supplierCategory" c, count(*)::int n FROM "SupplierListing" l JOIN "Product" p ON p.id = l."productId" WHERE p."categoryId" IS NULL AND l.status='PUBLISHED' GROUP BY 1 ORDER BY 2 DESC LIMIT 15`);
  console.log(JSON.stringify(unmapped));
  await db.$disconnect();
}
main();
