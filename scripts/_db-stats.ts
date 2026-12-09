import { PrismaClient } from "@prisma/client";
import { PrismaNeon } from "@prisma/adapter-neon";
import { neonConfig } from "@neondatabase/serverless";
import ws from "ws";
neonConfig.webSocketConstructor = ws;
const db = new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL! }) } as never);
async function main() {
  const r = await db.$queryRawUnsafe<{ size: string; products: number; published: number; held: number; listings: number }[]>(`SELECT pg_size_pretty(pg_database_size(current_database())) size,
    (SELECT count(*)::int FROM "Product") products,
    (SELECT count(*)::int FROM "Product" WHERE published) published,
    (SELECT count(*)::int FROM "Product" WHERE "complianceStatus"='HELD') held,
    (SELECT count(*)::int FROM "SupplierListing") listings`);
  const t = await db.$queryRawUnsafe<{ t: string; s: string }[]>(`SELECT relname::text t, pg_size_pretty(pg_total_relation_size(relid)) s FROM pg_catalog.pg_statio_user_tables ORDER BY pg_total_relation_size(relid) DESC LIMIT 6`);
  console.log(JSON.stringify(r[0]), JSON.stringify(t));
  await db.$disconnect();
}
main();
