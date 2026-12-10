// Applies catalogue rules to products already imported: title clean-up, hides products whose title says nothing,
// and re-runs the compliance check on anything that looks like a children's product.
import { PrismaClient } from "@prisma/client";
import { PrismaNeon } from "@prisma/adapter-neon";
import { neonConfig } from "@neondatabase/serverless";
import ws from "ws";
import { cleanProductTitle, isUselessTitle } from "../src/lib/catalog/title";
import { refreshProductCompliance } from "../src/lib/compliance/evaluate";
import { evaluateNeverSell } from "../src/lib/compliance/never-sell";
neonConfig.webSocketConstructor = ws;
const db = new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL_UNPOOLED! }) } as never);
async function main() {
  let cleaned = 0, hidden = 0, kids = 0, kidsHeld = 0;
  for (let cursor: string | undefined; ;) {
    const rows = await db.product.findMany({ take: 500, ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}), orderBy: { id: "asc" },
      select: { id: true, title: true, published: true, listings: { select: { supplierCategory: true } } } });
    if (rows.length === 0) break;
    for (const r of rows) {
      const t = cleanProductTitle(r.title);
      if (t !== r.title) { await db.product.update({ where: { id: r.id }, data: { title: t } }); cleaned++; }
      if (r.published && isUselessTitle(t)) { await db.product.update({ where: { id: r.id }, data: { published: false } }); hidden++; continue; }
      const hit = evaluateNeverSell({ title: t, supplierCategory: r.listings.map((l) => l.supplierCategory).filter(Boolean).join(" ") }).some((m) => m.ruleId === "childrens-product");
      if (hit) {
        kids++;
        const out = await refreshProductCompliance(db, r.id);
        if (out.status !== "CLEARED") kidsHeld++;
      }
    }
    cursor = rows[rows.length - 1].id;
  }
  console.log(JSON.stringify({ cleaned, hidden, kidsMatched: kids, kidsNowHeld: kidsHeld }));
  await db.$disconnect();
}
void main();
