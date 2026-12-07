import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import manifest from "../../app/manifest";

const root = path.resolve(__dirname, "../../..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");

describe("PWA assets", () => {
  it("manifest is installable: name, start_url, standalone, 192/512 and maskable icons that exist", () => {
    const m = manifest();
    expect(m.name).toBeTruthy();
    expect(m.start_url).toBe("/");
    expect(m.display).toBe("standalone");
    const keys = (m.icons ?? []).map((i) => `${i.sizes}:${i.purpose}`);
    expect(keys).toEqual(expect.arrayContaining(["192x192:any", "512x512:any", "512x512:maskable"]));
    for (const i of m.icons ?? []) expect(statSync(path.join(root, "public", i.src)).size).toBeGreaterThan(500);
  });
  it("service worker never touches admin, api, account, cart, checkout or non-GET", () => {
    const sw = read("public/sw.js");
    expect(sw).toMatch(/admin\|api\|account\|cart\|checkout/);
    expect(sw).toMatch(/req\.method !== "GET"/);
    expect(existsSync(path.join(root, "public/offline.html"))).toBe(true);
    expect(read("public/offline.html")).toMatch(/name="viewport"/);
  });
});

describe("deployment artefacts", () => {
  it("shell scripts are syntactically valid", () => {
    for (const s of ["scripts/backup.sh", "scripts/restore-test.sh", "scripts/backup-selftest.sh", "scripts/lib/pg-common.sh"]) {
      expect(() => execFileSync("bash", ["-n", path.join(root, s)])).not.toThrow();
    }
  });
  it(".env.example documents every variable the ops code reads", () => {
    const env = read(".env.example");
    for (const v of ["DATABASE_URL", "SECRETS_KEY", "ADMIN_PASSWORD", "CRON_SECRET", "STORE_MODE", "NEXT_PUBLIC_SITE_URL", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "ALLOW_LIVE_STRIPE", "EMAIL_API_KEY", "ERROR_WEBHOOK_URL", "HEALTHCHECK_WORKER_URL", "HEALTHCHECK_BACKUP_URL", "LOG_LEVEL", "BACKUP_DIR", "BACKUP_ENCRYPT_PASSPHRASE_FILE", "BACKUP_UPLOAD_CMD", "POSTGRES_PASSWORD", "CJ_API_KEY", "CJ_OPEN_ID"]) {
      expect(env, v).toMatch(new RegExp(`^${v}=`, "m"));
    }
  });
  it("the example env is refused as-is in production (no secrets are pre-filled)", async () => {
    const { validateEnv } = await import("../ops/env");
    const vars: Record<string, string> = {};
    for (const l of read(".env.example").split("\n")) { const m = l.match(/^([A-Z_]+)=(.*)$/); if (m) vars[m[1]] = m[2].replace(/\s+#.*$/, "").replace(/^"|"$/g, ""); }
    const r = validateEnv({ ...vars, NODE_ENV: "production" }, { production: true });
    expect(r.errors.map((e) => e.code)).toEqual(expect.arrayContaining(["SECRETS_KEY", "ADMIN_PASSWORD"]));
  });
  it("systemd units, compose and netlify config exist and the worker/web refuse unsafe config via the shared check", () => {
    for (const f of ["netlify.toml", "Dockerfile", "docker-compose.yml", "deploy/systemd/smash-web.service", "deploy/systemd/smash-worker.service", "deploy/systemd/smash-backup.timer"]) expect(existsSync(path.join(root, f)), f).toBe(true);
    expect(read("scripts/worker.ts")).toMatch(/assertSafeEnv\(process\.env\)/);
    expect(read("src/instrumentation.ts")).toMatch(/assertSafeEnv/);
  });
});
