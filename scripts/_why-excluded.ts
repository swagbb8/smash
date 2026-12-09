import { PrismaClient } from "@prisma/client";
import { PrismaNeon } from "@prisma/adapter-neon";
import { neonConfig } from "@neondatabase/serverless";
import ws from "ws";
neonConfig.webSocketConstructor = ws;
const db = new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL! }) } as never);
async function main() {
  const rows = await db.$queryRawUnsafe<{ r: string; n: number }[]>(`SELECT r, count(*)::int n FROM (
      SELECT jsonb_array_elements_text(COALESCE(l."rawPayload"->'reasons', '[]'::jsonb)) r FROM "SupplierListing" l WHERE l."lastCheckedAt" > now() - interval '20 minutes' AND l.status = 'EXCLUDED'
    ) x GROUP BY r ORDER BY n DESC LIMIT 12`).catch((e) => { console.log("q1", String(e).slice(0, 200)); return []; });
  console.log(JSON.stringify(rows));
  const ex = await db.$queryRawUnsafe<{ d: number | null; c: number; s: number }[]>(`SELECT "deliveryDaysMax" d, "costCents" c, "shippingCents" s FROM "SupplierListing" WHERE "lastCheckedAt" > now() - interval '20 minutes' LIMIT 8`);
  console.log(JSON.stringify(ex));
  await db.$disconnect();
}
main();
