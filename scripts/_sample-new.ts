import { PrismaClient } from "@prisma/client";
import { PrismaNeon } from "@prisma/adapter-neon";
import { neonConfig } from "@neondatabase/serverless";
import ws from "ws";
neonConfig.webSocketConstructor = ws;
const db = new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL! }) } as never);
async function main() {
  const rows = await db.$queryRawUnsafe<{ title: string; price: number }[]>(`SELECT p.title, (SELECT min(v."priceCents") FROM "Variant" v WHERE v."productId"=p.id AND v.available) price
    FROM "Product" p JOIN "SupplierListing" l ON l."productId"=p.id JOIN "Supplier" s ON s.id=l."supplierId"
    WHERE p.published AND s.code='cj' AND p."createdAt" > now() - interval '20 hours' ORDER BY random() LIMIT 80`);
  console.log(rows.map((r) => `${((r.price ?? 0) / 100).toFixed(2)} ${r.title.slice(0, 80)}`).join("\n"));
  await db.$disconnect();
}
main();
