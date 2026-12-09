// One-off: clean titles of products already imported (new imports are cleaned on the way in).
import { PrismaClient } from "@prisma/client";
import { PrismaNeon } from "@prisma/adapter-neon";
import { neonConfig } from "@neondatabase/serverless";
import ws from "ws";
import { cleanProductTitle } from "../src/lib/catalog/title";
neonConfig.webSocketConstructor = ws;
const db = new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL! }) } as never);
async function main() {
  let changed = 0;
  for (let cursor: string | undefined; ;) {
    const rows = await db.product.findMany({ take: 500, ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}), orderBy: { id: "asc" }, select: { id: true, title: true } });
    if (rows.length === 0) break;
    for (const r of rows) {
      const t = cleanProductTitle(r.title);
      if (t !== r.title) { await db.product.update({ where: { id: r.id }, data: { title: t } }); changed++; }
    }
    cursor = rows[rows.length - 1].id;
  }
  console.log("titles cleaned:", changed);
  await db.$disconnect();
}
void main();
