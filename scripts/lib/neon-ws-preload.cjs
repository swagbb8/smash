// Preload for running scripts from a network where Postgres port 5432 is closed (this workspace): when NEON_WS=1, the
// app's shared database client (src/lib/db.ts reads globalThis.prisma) talks to Neon over its websocket instead of TCP.
// Usage: NEON_WS=1 NODE_OPTIONS=--require=./scripts/lib/neon-ws-preload.cjs npx tsx scripts/actions-import.ts
if (process.env.NEON_WS === "1" && !globalThis.prisma) {
  const { PrismaClient } = require("@prisma/client");
  const { PrismaNeon } = require("@prisma/adapter-neon");
  const { neonConfig } = require("@neondatabase/serverless");
  neonConfig.webSocketConstructor = require("ws");
  globalThis.prisma = new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL }) });
}
