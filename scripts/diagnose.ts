// Connection check for GitHub Actions (and local use). Prints only OK / MISSING / FAILED per check, never a value:
// this repository is public, so its Actions logs are too. Exit code 1 when a required check fails.
import { PrismaClient } from "@prisma/client";
import { CJClient } from "../src/lib/supplier/cj/client";

type Check = { name: string; ok: boolean; note: string };

async function main() {
  const checks: Check[] = [];
  const has = (k: string) => !!process.env[k] && process.env[k]!.trim().length > 0;
  checks.push({ name: "DATABASE_URL secret", ok: has("DATABASE_URL"), note: has("DATABASE_URL") ? "set" : "MISSING: add it at Settings > Secrets and variables > Actions" });
  checks.push({ name: "CJ_API_KEY secret", ok: has("CJ_API_KEY") || has("SECRETS_KEY"), note: has("CJ_API_KEY") ? "set" : has("SECRETS_KEY") ? "not set (SECRETS_KEY will read the key stored in the store)" : "MISSING" });

  if (has("DATABASE_URL")) {
    const db = new PrismaClient();
    try {
      await db.$queryRaw`SELECT 1`;
      const tables = await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM information_schema.tables WHERE table_name = 'Product'`;
      checks.push({ name: "Database", ok: Number(tables[0]?.n ?? 0) > 0, note: Number(tables[0]?.n ?? 0) > 0 ? "reachable, store tables present" : "reachable but the store tables are missing (wrong database?)" });
    } catch (e) {
      const m = (e as Error).message;
      checks.push({ name: "Database", ok: false, note: /pooler|prepared statement/i.test(m) ? "FAILED: use the connection string with pooling turned off" : "FAILED: cannot connect (check the DATABASE_URL secret)" });
    } finally { await db.$disconnect().catch(() => {}); }
  }

  if (has("CJ_API_KEY")) {
    try {
      const client = new CJClient({ apiKey: process.env.CJ_API_KEY!.trim(), requestsPerSecond: 1 });
      await client.get("/product/getCategory");
      checks.push({ name: "CJ Dropshipping", ok: true, note: "API key accepted" });
    } catch (e) {
      checks.push({ name: "CJ Dropshipping", ok: false, note: /auth|token|key|401|1600/i.test((e as Error).message) ? "FAILED: CJ refused the API key (copy it again from CJ > Authorization > API)" : "FAILED: CJ did not answer (try again later)" });
    }
  }

  for (const c of checks) console.log(`${c.ok ? "OK     " : "PROBLEM"}  ${c.name}: ${c.note}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const { appendFileSync } = await import("node:fs");
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### SMASH connection check\n\n${checks.map((c) => `- ${c.ok ? "✅" : "❌"} **${c.name}**: ${c.note}`).join("\n")}\n`);
  }
  process.exit(checks.every((c) => c.ok) ? 0 : 1);
}
void main();
