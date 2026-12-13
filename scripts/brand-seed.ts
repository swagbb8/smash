// Loads the generated SMASH artwork (brand/*.svg and *.png) into the brand library. Safe to run again (content-hashed).
// Local: npx tsx scripts/brand-seed.ts   Neon: NEON_WS=1 DATABASE_URL=<direct url> npx tsx scripts/brand-seed.ts
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { brandStyle, saveAsset, type Tone } from "../src/lib/originals/brand";

const FILES: [string, string, Tone][] = [
  ["smash-wordmark-dark", "wordmark", "DARK_ON_LIGHT"], ["smash-wordmark-light", "wordmark", "LIGHT_ON_DARK"],
  ["smash-wordmark-mono-black", "wordmark", "MONO_BLACK"], ["smash-wordmark-mono-white", "wordmark", "MONO_WHITE"],
  ["smash-mark-dark", "mark", "DARK_ON_LIGHT"], ["smash-mark-light", "mark", "LIGHT_ON_DARK"],
];

async function client(): Promise<PrismaClient> {
  if (process.env.NEON_WS !== "1") return new PrismaClient();
  const { PrismaNeon } = await import("@prisma/adapter-neon");
  const { neonConfig } = await import("@neondatabase/serverless");
  neonConfig.webSocketConstructor = (await import("ws")).default;
  return new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL! }) });
}

async function main() {
  const db = await client();
  await brandStyle(db);
  for (const [file, key, tone] of FILES) {
    for (const ext of ["svg", "png"]) {
      let bytes: Buffer;
      try { bytes = readFileSync(`brand/${file}.${ext}`); } catch { continue; }
      const a = await saveAsset(db, { key, tone, bytes });
      console.log(`${key} ${tone} ${ext} ${a.widthPx}x${a.heightPx} ${a.sha256.slice(0, 12)}`);
    }
  }
  await db.$disconnect();
}
void main();
