// Applies prisma/migrations to a Neon database over its secure websocket (port 443), for hosts where port 5432 is blocked.
// Records each migration in _prisma_migrations with Prisma's checksum, so `prisma migrate deploy` treats them as applied.
// Usage: set -a; . ./.env.neon; set +a; node scripts/neon-migrate.mjs
import { Pool, neonConfig } from "@neondatabase/serverless";
import ws from "ws";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
neonConfig.webSocketConstructor = ws;
const pool = new Pool({ connectionString: process.env.DATABASE_URL_UNPOOLED });
const c = await pool.connect();
await c.query(`CREATE TABLE IF NOT EXISTS "_prisma_migrations" ("id" VARCHAR(36) PRIMARY KEY NOT NULL, "checksum" VARCHAR(64) NOT NULL, "finished_at" TIMESTAMPTZ, "migration_name" VARCHAR(255) NOT NULL, "logs" TEXT, "rolled_back_at" TIMESTAMPTZ, "started_at" TIMESTAMPTZ NOT NULL DEFAULT now(), "applied_steps_count" INTEGER NOT NULL DEFAULT 0)`);
const done = new Set((await c.query(`SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL`)).rows.map((r) => r.migration_name));
const dir = "prisma/migrations";
const names = fs.readdirSync(dir).filter((d) => fs.existsSync(path.join(dir, d, "migration.sql"))).sort();
let applied = 0;
for (const name of names) {
  if (done.has(name)) continue;
  const sql = fs.readFileSync(path.join(dir, name, "migration.sql"), "utf8");
  const checksum = crypto.createHash("sha256").update(sql).digest("hex");
  await c.query("BEGIN");
  try {
    await c.query(sql);
    await c.query(`INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, started_at, applied_steps_count) VALUES ($1,$2,now(),$3,now(),1)`, [crypto.randomUUID(), checksum, name]);
    await c.query("COMMIT");
    applied++;
  } catch (e) {
    await c.query("ROLLBACK");
    console.error(`FAILED ${name}: ${e.message}`);
    process.exit(1);
  }
}
const t = await c.query(`SELECT count(*)::int n FROM information_schema.tables WHERE table_schema='public'`);
console.log(`migrations: ${names.length} total, ${applied} applied now; public tables: ${t.rows[0].n}`);
c.release(); await pool.end();
