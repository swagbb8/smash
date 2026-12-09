import { PrismaClient } from "@prisma/client";
import { PrismaNeon } from "@prisma/adapter-neon";
import { neonConfig } from "@neondatabase/serverless";
import ws from "ws";
import { rebuildKits } from "../src/lib/kits/builder";
neonConfig.webSocketConstructor = ws;
const db = new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL! }) } as never);
async function main() {
  const r = await rebuildKits(db, { force: true });
  for (const k of r.kits ?? []) console.log(k.key, `${k.filled}/${k.slots}`, k.published ? "LIVE" : "-");
  const kits = await db.kit.findMany({ where: { published: true }, include: { items: { include: { product: { select: { title: true } } } } } });
  for (const k of kits) console.log("\n" + k.title, k.items.map((i) => `${i.role}: ${i.product.title.slice(0, 60)}`).join(" | "));
  await db.$disconnect();
}
void main();
