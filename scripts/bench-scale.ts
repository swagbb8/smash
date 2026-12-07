// Scale benchmark for SIMULATED catalogues (100k / 500k / 1M rows), run against a benchmark database only.
//
// Usage:
//   SIM_DATABASE_URL=postgresql://smash:smash_dev@localhost:5432/smash_w9_bench?schema=public \
//     npx tsx scripts/bench-scale.ts <iterations> <out.json> [httpBase]
//
// Measures, after WARMUP calls, `iterations` timed calls of:
//   - queryProducts() (the function the shop, home and category pages call): unfiltered page 1, rotating text search,
//     category, category + price filter, price sort, deep pages (1000, 1979 and the page before last)
//   - PDP data: the product page's main query (by slug, with category and variants) plus its review queries
//   - sitemap-equivalent: a keyset walk over every published slug in batches of 50,000 (there is no sitemap route yet)
//   - import upsert: importFromSupplier() with the mock supplier, first insert and then update of the same products
//   - optional HTTP: GET of real pages from `next start` pointed at the same database (PDP, search, category, deep page)
// Database size, the biggest relations and this process's memory are reported too. Numbers are local-machine numbers.
import { writeFileSync } from "node:fs";
import { assertSimulationDatabase } from "./simulate-catalog";

const WARMUP = 5;

function stats(ms: number[]) {
  const s = [...ms].sort((a, b) => a - b);
  const pct = (p: number) => s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
  const r = (x: number) => Number(x.toFixed(1));
  return { n: s.length, p50: r(pct(50)), p95: r(pct(95)), max: r(s[s.length - 1]), mean: r(ms.reduce((a, b) => a + b, 0) / ms.length) };
}

async function time<T>(iterations: number, fn: (i: number) => Promise<T>) {
  for (let i = 0; i < WARMUP; i++) await fn(i);
  const ms: number[] = [];
  let last: T | undefined;
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    last = await fn(i + WARMUP);
    ms.push(performance.now() - t0);
  }
  return { ...stats(ms), last };
}

async function main() {
  const url = process.env.SIM_DATABASE_URL;
  if (!url) throw new Error("Set SIM_DATABASE_URL to a benchmark database (name contains sim, test or bench).");
  const dbName = assertSimulationDatabase(url);
  const iterations = Number(process.argv[2] ?? 50);
  const out = process.argv[3] ?? "/tmp/bench-scale.json";
  const httpBase = process.argv[4];
  process.env.DATABASE_URL = url;
  delete process.env.STORE_MODE;

  const { queryProducts } = await import("../src/lib/storefront/search");
  const { db } = await import("../src/lib/db");
  const { importFromSupplier } = await import("../src/lib/automation/import");
  const { MockSupplier } = await import("../src/lib/supplier/mock/adapter");
  const { mockCatalog } = await import("../src/lib/supplier/mock/catalog");
  const [{ current_database: connected }] = await db.$queryRaw<{ current_database: string }[]>`SELECT current_database()`;
  if (connected !== dbName) throw new Error(`Refusing to benchmark: connected to "${connected}", expected "${dbName}".`);

  const [{ products, simulated }] = await db.$queryRaw<{ products: number; simulated: number }[]>`
    SELECT count(*)::int AS products, count(*) FILTER (WHERE "title" LIKE '[SIMULATED]%')::int AS simulated FROM "Product"`;
  const first = await queryProducts({ pageSize: 48 });
  const lastPage = Math.max(1, first.pages);
  const terms = ["ceramic", "mug", "steel", "hoodie", "lamp", "speaker", "bamboo", "leather", "compact", "premium", "ceramic mug", "everyday bottle"];
  const slugs = (await db.$queryRaw<{ slug: string }[]>`SELECT "slug" FROM "Product" WHERE "published" ORDER BY md5("id") LIMIT 200`).map((r) => r.slug);
  const results: Record<string, unknown> = {};
  const log = (name: string, r: object) => { results[name] = r; console.log(`${name}: ${JSON.stringify(r)}`); };

  const q = (p: Parameters<typeof queryProducts>[0]) => async () => { const r = await queryProducts(p); return { total: r.total, items: r.items.length }; };
  log("unfiltered page 1 (24)", await time(iterations, q({ page: 1, pageSize: 24 })));
  log("text search, rotating terms (24)", await time(iterations, async (i) => { const r = await queryProducts({ q: terms[i % terms.length], pageSize: 24 }); return { total: r.total, items: r.items.length }; }));
  log("category electronics (24)", await time(iterations, q({ category: "electronics", pageSize: 24 })));
  log("category + price $10-$50 (24)", await time(iterations, q({ category: "supplements", minPrice: 1000, maxPrice: 5000, pageSize: 24 })));
  log("price ascending, page 1 (24)", await time(iterations, q({ sort: "price-asc", pageSize: 24 })));
  log("price descending, page 1 (24)", await time(iterations, q({ sort: "price-desc", pageSize: 24 })));
  log("newest, page 1 (24)", await time(iterations, q({ sort: "newest", pageSize: 24 })));
  log("category + price, price ascending (24)", await time(iterations, q({ category: "supplements", minPrice: 1000, maxPrice: 5000, sort: "price-asc", pageSize: 24 })));
  log("deep page 1000 (48)", await time(iterations, q({ page: 1000, pageSize: 48 })));
  log("deep page 1979 (48)", await time(iterations, q({ page: 1979, pageSize: 48 })));
  log(`page before last, ${Math.max(1, lastPage - 1)} (48)`, await time(Math.min(iterations, 20), q({ page: Math.max(1, lastPage - 1), pageSize: 48 })));

  log("PDP data (product + variants + category + reviews)", await time(iterations, async (i) => {
    const product = await db.product.findFirst({ where: { slug: slugs[i % slugs.length], published: true }, include: { category: true, variants: { where: { available: true }, orderBy: { priceCents: "asc" } } } });
    if (!product) throw new Error("slug not found");
    await Promise.all([
      db.review.aggregate({ where: { productId: product.id, published: true }, _avg: { rating: true }, _count: true }),
      db.review.findMany({ where: { productId: product.id, published: true }, orderBy: { createdAt: "desc" }, take: 20 }),
    ]);
    return product.variants.length;
  }));

  // Sitemap-equivalent: what a sitemap index (50,000 URLs per file) would have to read.
  const sitemapRuns: number[] = [];
  let urls = 0;
  for (let run = 0; run < 3; run++) {
    const t0 = performance.now();
    let after = "";
    urls = 0;
    for (;;) {
      const rows = await db.$queryRaw<{ id: string; slug: string }[]>`SELECT "id", "slug" FROM "Product" WHERE "published" AND "id" > ${after} ORDER BY "id" LIMIT 50000`;
      if (rows.length === 0) break;
      urls += rows.length;
      after = rows[rows.length - 1].id;
    }
    sitemapRuns.push(performance.now() - t0);
  }
  log("sitemap-equivalent full slug walk (keyset, 50k per batch)", { ...stats(sitemapRuns), urls, files: Math.ceil(urls / 50000) });

  // Import upsert into the big catalogue: 200 mock (sandbox) products, first as inserts, then as updates.
  await db.$executeRawUnsafe(`DELETE FROM "Product" WHERE "id" IN (SELECT "productId" FROM "SupplierListing" sl JOIN "Supplier" s ON s."id" = sl."supplierId" WHERE s."code" = 'mock')`);
  const supplier = new MockSupplier(mockCatalog(200));
  for (const phase of ["insert", "update"]) {
    const t0 = performance.now();
    const rep = await importFromSupplier(db, supplier, { pagesPerKeyword: 1, pageSize: 200 });
    const ms = performance.now() - t0;
    log(`import upsert, 200 products (${phase})`, { totalMs: Number(ms.toFixed(0)), perProductMs: Number((ms / rep.scanned).toFixed(2)), scanned: rep.scanned, published: rep.published, merged: rep.merged, errors: rep.errors.length });
  }
  await db.$executeRawUnsafe(`DELETE FROM "Product" WHERE "id" IN (SELECT "productId" FROM "SupplierListing" sl JOIN "Supplier" s ON s."id" = sl."supplierId" WHERE s."code" = 'mock')`);

  if (httpBase) {
    const get = (path: string) => async () => { const r = await fetch(httpBase + path); await r.arrayBuffer(); if (r.status !== 200) throw new Error(`${path} -> ${r.status}`); return r.status; };
    const httpIters = Math.min(iterations, 30);
    log("HTTP PDP /product/<slug>", await time(httpIters, async (i) => get(`/product/${slugs[i % slugs.length]}`)()));
    log("HTTP /shop?q=<term>", await time(httpIters, async (i) => get(`/shop?q=${encodeURIComponent(terms[i % terms.length])}`)()));
    log("HTTP /category/electronics", await time(httpIters, get("/category/electronics")));
    log("HTTP /shop?page=1979", await time(httpIters, get("/shop?page=1979")));
  }

  const [{ bytes }] = await db.$queryRaw<{ bytes: bigint }[]>`SELECT pg_database_size(current_database()) AS bytes`;
  const rels = await db.$queryRaw<{ relation: string; mb: number }[]>`
    SELECT c.relname AS relation, round(pg_total_relation_size(c.oid) / 1048576.0)::int AS mb
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r','i') ORDER BY pg_total_relation_size(c.oid) DESC LIMIT 12`;
  const mem = process.memoryUsage();
  const summary = {
    database: dbName, products, simulated, iterations, warmup: WARMUP, lastPage,
    dbSizeMB: Math.round(Number(bytes) / 1048576), largestRelationsMB: rels,
    benchProcessMemoryMB: { rss: Math.round(mem.rss / 1048576), heapUsed: Math.round(mem.heapUsed / 1048576) },
    results,
  };
  writeFileSync(out, JSON.stringify(summary, null, 2));
  console.log(`[bench] wrote ${out}; db ${summary.dbSizeMB} MB; rss ${summary.benchProcessMemoryMB.rss} MB`);
  await db.$disconnect();
}

main().catch((e) => { console.error((e as Error).message); process.exit(1); });
