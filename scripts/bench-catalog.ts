// Latency benchmark for the storefront product queries, run against a simulation database only.
//
// Usage:
//   SIM_DATABASE_URL=postgresql://smash:smash_dev@localhost:5432/smash_w1_sim npx tsx scripts/bench-catalog.ts [iterations]
//
// Measures queryProducts() (the same function the shop, home and category pages call) for:
//   1. unfiltered first page
//   2. text search (rotating terms, so the posting lists differ between calls)
//   3. category (parent, includes descendants) + price filter
//   4. deep pagination (page 1000, and the page just before the last one)
// Each case runs WARMUP calls first, then `iterations` timed calls. Numbers are local-machine numbers.
import { assertSimulationDatabase } from "./simulate-catalog";

const WARMUP = 5;

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

async function main() {
  const url = process.env.SIM_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("Set SIM_DATABASE_URL to a simulation database.");
  const dbName = assertSimulationDatabase(url);
  const iterations = Number(process.argv[2] ?? 100);
  if (!Number.isInteger(iterations) || iterations < 10) throw new Error("iterations must be an integer of at least 10");

  // The app's db singleton reads DATABASE_URL when it is first imported, so point it at the simulation database first.
  process.env.DATABASE_URL = url;
  delete process.env.STORE_MODE;
  const { queryProducts } = await import("../src/lib/storefront/search");
  const { db } = await import("../src/lib/db");
  const [{ current_database: connected }] = await db.$queryRaw<{ current_database: string }[]>`SELECT current_database()`;
  if (connected !== dbName) throw new Error(`Refusing to benchmark: connected to "${connected}", expected "${dbName}".`);

  const [{ n: rows }] = await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "Product"`;
  const first = await queryProducts({ pageSize: 48 });
  const lastPage = Math.max(1, first.pages);
  const searchTerms = ["ceramic", "mug", "steel", "hoodie", "lamp", "speaker", "bamboo", "leather", "compact", "premium", "ceramic mug", "everyday bottle"];

  type Case = { name: string; run: (i: number) => Promise<{ total: number; items: number }> };
  const cases: Case[] = [
    { name: "1. unfiltered first page (24)", run: async () => { const r = await queryProducts({ page: 1, pageSize: 24 }); return { total: r.total, items: r.items.length }; } },
    { name: "2. text search (rotating terms, 24)", run: async (i) => { const r = await queryProducts({ q: searchTerms[i % searchTerms.length], pageSize: 24 }); return { total: r.total, items: r.items.length }; } },
    { name: "3. category + price filter (24)", run: async () => { const r = await queryProducts({ category: "supplements", minPrice: 1000, maxPrice: 5000, pageSize: 24 }); return { total: r.total, items: r.items.length }; } },
    { name: "4a. deep pagination, page 1000 (48)", run: async () => { const r = await queryProducts({ page: 1000, pageSize: 48 }); return { total: r.total, items: r.items.length }; } },
    { name: "4b. deep pagination, page before last (48)", run: async () => { const r = await queryProducts({ page: Math.max(1, lastPage - 1), pageSize: 48 }); return { total: r.total, items: r.items.length }; } },
  ];

  console.log(`[bench] database=${dbName} products=${rows} iterations=${iterations} warmup=${WARMUP} storeMode=non-production`);
  const results: Record<string, unknown>[] = [];
  for (const c of cases) {
    for (let i = 0; i < WARMUP; i++) await c.run(i);
    const ms: number[] = [];
    let last = { total: 0, items: 0 };
    for (let i = 0; i < iterations; i++) {
      const t0 = performance.now();
      last = await c.run(i);
      ms.push(performance.now() - t0);
    }
    const sorted = [...ms].sort((a, b) => a - b);
    const row = {
      case: c.name,
      p50: Number(percentile(sorted, 50).toFixed(1)),
      p95: Number(percentile(sorted, 95).toFixed(1)),
      max: Number(sorted[sorted.length - 1].toFixed(1)),
      mean: Number((ms.reduce((a, b) => a + b, 0) / ms.length).toFixed(1)),
      matchingTotal: last.total,
      itemsOnPage: last.items,
    };
    results.push(row);
    console.log(`${row.case}: p50=${row.p50}ms p95=${row.p95}ms max=${row.max}ms mean=${row.mean}ms total=${row.matchingTotal} items=${row.itemsOnPage}`);
  }
  console.log(JSON.stringify({ database: dbName, products: rows, iterations, results }, null, 2));
  await db.$disconnect();
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
