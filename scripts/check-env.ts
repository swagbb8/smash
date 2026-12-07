// Validates an env file (or the current environment) with the same rules the app uses at boot.
//   npx tsx scripts/check-env.ts .env.production
// Exit code 1 when production boot would be refused. Values are never printed.
import { readFileSync } from "node:fs";
import { validateEnv } from "../src/lib/ops/env";

const file = process.argv[2];
const env: Record<string, string | undefined> = { ...process.env };
if (file) {
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^"(.*)"$/, "$1").replace(/\s+#.*$/, "");
  }
}
const r = validateEnv({ ...env, NODE_ENV: "production" }, { production: true });
for (const e of r.errors) console.log(`ERROR  [${e.code}] ${e.message}`);
for (const w of r.warnings) console.log(`warn   [${w.code}] ${w.message}`);
console.log(r.errors.length === 0 ? "OK: production boot would be allowed." : `REFUSED: ${r.errors.length} problem(s) would stop production boot.`);
process.exit(r.errors.length === 0 ? 0 : 1);
