import { defineConfig } from "vitest/config";
import path from "node:path";

// Tests always run against the separate test database so dev data is never truncated.
const testUrl = process.env.TEST_DATABASE_URL ?? "postgresql://smash:smash_dev@localhost:5432/smash_market_test?schema=public";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
    fileParallelism: false,
    testTimeout: 20000,
    env: { RECALL_FEEDS: "off", DATABASE_URL: testUrl, TEST_DATABASE_URL: testUrl, SECRETS_KEY: Buffer.alloc(32, 7).toString("base64") },
  },
});
