// Bulk-inserts simulated products for scale testing. Never touches real data.
//
// Usage:
//   SIM_DATABASE_URL=postgresql://smash:smash_dev@localhost:5432/smash_w1_sim npx tsx scripts/simulate-catalog.ts 100000
//
// Safety:
//   - The database name must contain the word "sim", "test" or "bench" (e.g. smash_w1_sim, smash_w9_bench). Anything else is refused.
//   - Every simulated product title starts with "[SIMULATED]". Previous simulated rows are removed before inserting.
//   - Rows are generated in SQL from generate_series with deterministic hashes, so runs are reproducible.
//   - Count: default 10000, max 1000000.
import { PrismaClient } from "@prisma/client";
import { DEPARTMENTS } from "../src/lib/catalog/taxonomy";

export const SIM_TITLE_PREFIX = "[SIMULATED]";
export const DEFAULT_COUNT = 10_000;
export const MAX_COUNT = 1_000_000;
const CHUNK = 100_000;

/** Returns the database name, or throws unless it contains "sim", "test" or "bench" as a whole word. */
export function assertSimulationDatabase(url: string): string {
  let name: string;
  try {
    name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
  } catch {
    throw new Error("Refusing to run: the database URL could not be parsed.");
  }
  if (!/(^|[_-])(sim|test|bench)([_-]|$)/i.test(name)) {
    throw new Error(`Refusing to run: database "${name}" must contain the word "sim", "test" or "bench" in its name.`);
  }
  return name;
}

export function parseCount(arg: string | undefined): number {
  if (arg === undefined) return DEFAULT_COUNT;
  const n = Number(arg);
  if (!Number.isInteger(n) || n < 1 || n > MAX_COUNT) {
    throw new Error(`Count must be an integer from 1 to ${MAX_COUNT}; got "${arg}".`);
  }
  return n;
}

// Word lists are fixed constants, never user input, so they are safe to inline into SQL.
const ADJ = ["Compact", "Classic", "Premium", "Everyday", "Portable", "Minimal", "Heavy-duty", "Soft", "Insulated", "Foldable", "Rechargeable", "Ergonomic"];
const MATERIAL = ["Ceramic", "Steel", "Cotton", "Bamboo", "Silicone", "Leather", "Canvas", "Glass", "Wool", "Aluminum", "Nylon", "Oak"];
const NOUN = ["coffee mug", "hoodie", "drill bit set", "desk lamp", "speaker", "vase", "throw blanket", "jacket", "sneaker", "toolkit", "phone stand", "candle", "pet bowl", "cutting board", "water bottle", "backpack", "wall clock", "lip balm", "chew toy", "food container"];
const BRAND = ["Northfield", "Kestrel", "Alder and Co", "Brightline", "Harbor", "Tessera", "Quillon", "Maple Row", "Vantor", "Solenne"];

const sqlList = (items: string[]) => `ARRAY[${items.map((s) => `'${s.replace(/'/g, "''")}'`).join(",")}]`;
const pick = (items: string[], key: string) =>
  `(${sqlList(items)})[1 + (abs(hashtext(g.i::text || '${key}')::bigint) % ${items.length})::int]`;

async function resetAndCategories(db: PrismaClient) {
  // Simulated rows only: title prefix match. Variants cascade with their product.
  const removed = await db.$executeRawUnsafe(`DELETE FROM "Product" WHERE "title" LIKE '${SIM_TITLE_PREFIX}%'`);
  for (const dept of DEPARTMENTS) {
    const parent = await db.category.upsert({
      where: { slug: dept.slug },
      update: { name: dept.name },
      create: { slug: dept.slug, name: dept.name },
    });
    for (const child of dept.children ?? []) {
      await db.category.upsert({
        where: { slug: child.slug },
        update: { name: child.name, parentId: parent.id },
        create: { slug: child.slug, name: child.name, parentId: parent.id },
      });
    }
  }
  return removed;
}

async function insertChunk(db: PrismaClient, from: number, to: number) {
  // Product ids and slugs are derived from the row number, so reruns produce the same rows.
  await db.$executeRawUnsafe(`
    WITH cats AS (SELECT array_agg("id" ORDER BY "slug") AS ids, count(*)::int AS n FROM "Category")
    INSERT INTO "Product" ("id","slug","title","description","brand","categoryId","dedupeKey","imageUrls",
                           "published","createdAt","updatedAt","trendScore","discountPercent")
    SELECT
      'sim-p-' || lpad(g.i::text, 8, '0'),
      'sim-' || lpad(g.i::text, 8, '0'),
      '${SIM_TITLE_PREFIX} ' || ${pick(ADJ, "adj")} || ' ' || ${pick(MATERIAL, "mat")} || ' ' || ${pick(NOUN, "noun")} || ' #' || g.i,
      'Simulated listing ' || g.i || ' for scale testing. Not a real product.',
      CASE WHEN g.i % 10 = 0 THEN NULL ELSE ${pick(BRAND, "brand")} END,
      CASE WHEN g.i % 20 = 0 THEN NULL ELSE cats.ids[1 + (g.i % cats.n)] END,
      'sim-key-' || g.i,
      ARRAY['https://images.example.invalid/sim/' || g.i || '.jpg'],
      (g.i % 20 <> 0),
      TIMESTAMP '2026-01-01' + ((g.i % 300) || ' days')::interval,
      now(),
      (abs(hashtext(g.i::text || 'trend')::bigint) % 10000) / 100.0,
      CASE WHEN g.i % 7 = 0 THEN 10 + (g.i % 30) ELSE 0 END
    FROM generate_series($1::int, $2::int) AS g(i) CROSS JOIN cats`, from, to);

  await db.$executeRawUnsafe(`
    INSERT INTO "Variant" ("id","productId","sku","optionLabel","priceCents","compareAtCents","available")
    SELECT 'sim-v-' || lpad(g.i::text, 8, '0') || 'a', 'sim-p-' || lpad(g.i::text, 8, '0'),
           'SIM-' || lpad(g.i::text, 8, '0') || 'A', 'Standard',
           500 + (abs(hashtext(g.i::text || 'price')::bigint) % 20000)::int,
           CASE WHEN g.i % 7 = 0 THEN (550 + (abs(hashtext(g.i::text || 'price')::bigint) % 20000))::int ELSE NULL END,
           true
    FROM generate_series($1::int, $2::int) AS g(i)`, from, to);

  await db.$executeRawUnsafe(`
    INSERT INTO "Variant" ("id","productId","sku","optionLabel","priceCents","compareAtCents","available")
    SELECT 'sim-v-' || lpad(g.i::text, 8, '0') || 'b', 'sim-p-' || lpad(g.i::text, 8, '0'),
           'SIM-' || lpad(g.i::text, 8, '0') || 'B', 'Large',
           800 + (abs(hashtext(g.i::text || 'price')::bigint) % 20000)::int, NULL, true
    FROM generate_series($1::int, $2::int) AS g(i) WHERE g.i % 3 = 0`, from, to);
}

async function main() {
  const url = process.env.SIM_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("Set SIM_DATABASE_URL to a simulation database (name contains sim or test).");
  const dbName = assertSimulationDatabase(url);
  const count = parseCount(process.argv[2]);

  const db = new PrismaClient({ datasources: { db: { url } } });
  const started = Date.now();
  try {
    const removed = await resetAndCategories(db);
    console.log(`[sim] database=${dbName} count=${count} removed_previous_simulated=${removed}`);
    for (let from = 1; from <= count; from += CHUNK) {
      const to = Math.min(count, from + CHUNK - 1);
      const t0 = Date.now();
      await insertChunk(db, from, to);
      console.log(`[sim] rows ${from}-${to} inserted in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    }
    for (const table of ["Category", "Variant", "Product"]) await db.$executeRawUnsafe(`ANALYZE "${table}"`);

    const [{ products, unprefixed }] = await db.$queryRawUnsafe<{ products: number; unprefixed: number }[]>(`
      SELECT count(*)::int AS products,
             count(*) FILTER (WHERE "title" NOT LIKE '${SIM_TITLE_PREFIX} %')::int AS unprefixed
      FROM "Product" WHERE "id" LIKE 'sim-p-%'`);
    const [{ variants }] = await db.$queryRawUnsafe<{ variants: number }[]>(
      `SELECT count(*)::int AS variants FROM "Variant" WHERE "id" LIKE 'sim-v-%'`);
    if (unprefixed !== 0 || products !== count) {
      throw new Error(`Verification failed: products=${products} expected=${count} unprefixedTitles=${unprefixed}`);
    }
    console.log(JSON.stringify({
      database: dbName, requested: count, simulatedProducts: products, simulatedVariants: variants,
      titlesWithoutPrefix: unprefixed, seconds: Number(((Date.now() - started) / 1000).toFixed(1)),
    }, null, 2));
  } finally {
    await db.$disconnect();
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error((e as Error).message);
    process.exit(1);
  });
}
