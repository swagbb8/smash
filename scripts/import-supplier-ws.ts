// Bulk CJ import over Neon's websocket, run from the workspace against the preview database (the always-on worker's job, done by hand
// while no worker host is set up). Same pipeline, compliance gate, profit rules and daily limit as the store.
import { PrismaClient } from "@prisma/client";
import { PrismaNeon } from "@prisma/adapter-neon";
import { neonConfig } from "@neondatabase/serverless";
import ws from "ws";
import { buildAdapterFor } from "../src/lib/supplier/connections";
import { importFromSupplier } from "../src/lib/automation/import";
neonConfig.webSocketConstructor = ws;
const KEYWORDS = ["", "fitness", "gym", "yoga", "resistance band", "dumbbell", "shaker bottle", "phone", "headphones", "speaker", "charger", "smart watch", "led", "camera",
  "dog", "cat", "pet bed", "car", "car accessories", "kitchen", "home decor", "storage", "bathroom", "tools", "garden", "camping", "outdoor",
  "women dress", "men shirt", "hoodie", "shoes", "sneakers", "bag", "backpack", "jewelry", "necklace", "watch", "beauty", "makeup", "hair",
  "toys", "kids", "baby", "office", "desk", "gaming", "keyboard", "mouse", "lamp", "furniture"];
async function main() {
  const db = new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL_UNPOOLED! }) });
  const adapter = await buildAdapterFor(db, "cj");
  const deadline = Date.now() + Number(process.env.BUDGET_MIN ?? 9) * 60_000;
  const keywords = process.env.KEYWORDS ? process.env.KEYWORDS.split("|").map((k) => k.trim()).filter(Boolean) : KEYWORDS;
  const pageSize = Number(process.env.PAGE_SIZE ?? 50);
  const resume = process.env.RESUME !== "0";
  // PER_KEYWORD_PAGES: take only the first N pages of each keyword (a wide, shallow sweep), keyword by keyword.
  const perKeyword = process.env.PER_KEYWORD_PAGES ? Number(process.env.PER_KEYWORD_PAGES) : 0;
  let r = { scanned: 0, published: 0, excluded: 0, held: 0, errors: [] as { message: string }[] };
  if (perKeyword > 0) {
    let done = 0;
    for (const kw of keywords) {
      if (Date.now() > deadline) break;
      const one = await importFromSupplier(db, adapter!, { keywords: [kw], pageSize, deadline, resume, maxPages: perKeyword, maxDatabaseBytes: Number(process.env.IMPORT_MAX_DB_MB ?? 850) * 1048576, skipCheckedWithinMs: 3 * 86_400_000 });
      r = { scanned: r.scanned + one.scanned, published: r.published + one.published, excluded: r.excluded + one.excluded, held: r.held + one.held,
        errors: [...r.errors, ...one.errors.filter((e) => !e.message.startsWith("time budget reached"))] };
      if (one.errors.some((e) => /rate limit|storage cap/i.test(e.message))) break;
      done += 1;
      if (done % 10 === 0) console.log(JSON.stringify({ at: new Date().toISOString().slice(11, 19), keywordsDone: done, of: keywords.length, scanned: r.scanned, published: r.published, held: r.held, excluded: r.excluded }));
    }
  } else {
    r = await importFromSupplier(db, adapter!, { keywords, pageSize, deadline, resume, maxPages: process.env.MAX_PAGES ? Number(process.env.MAX_PAGES) : undefined });
  }
  const pub = await db.product.count({ where: { published: true, listings: { some: { supplier: { code: "cj" } } } } });
  console.log(JSON.stringify({ scanned: r.scanned, published: r.published, excluded: r.excluded, held: r.held, errors: r.errors.length, firstError: r.errors[0]?.message?.slice(0, 160), cjPublishedTotal: pub }));
  const kinds = [...new Set(r.errors.map((e) => e.message.replace(/\s+/g, " ").slice(-260)))].slice(0, 4);
  if (kinds.length) console.log(JSON.stringify({ errorKinds: kinds }));
  await db.$disconnect();
}
void main().catch((e) => { console.error("failed:", (e as Error).message.slice(0, 300)); process.exit(1); });
