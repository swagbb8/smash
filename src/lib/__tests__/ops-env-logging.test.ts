import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { assertSafeEnv, validateEnv, UnsafeConfigError } from "../ops/env";
import { createLogger, redact, setLogSink } from "../ops/logger";
import { captureError, fingerprintOf } from "../ops/errors";
import { checkReadiness } from "../ops/readiness";
import { collectAlerts } from "../ops/alerts";
import { GET as healthGET } from "../../app/api/health/route";

const db = new PrismaClient();
const KEY = Buffer.alloc(32, 9).toString("base64");
const good = { NODE_ENV: "production", DATABASE_URL: "postgresql://u:p@h/db", SECRETS_KEY: KEY, ADMIN_PASSWORD: "a-long-unique-password", STRIPE_SECRET_KEY: "sk_test_abcdefgh12345678", STRIPE_WEBHOOK_SECRET: "whsec_abcdefgh12345678", CRON_SECRET: "x".repeat(40), NEXT_PUBLIC_SITE_URL: "https://shop.example.org", STORE_MODE: "production" };

beforeAll(async () => { await db.$connect(); });
afterAll(async () => { setLogSink(); await db.$disconnect(); });
beforeEach(async () => { await db.$executeRawUnsafe(`TRUNCATE "ErrorEvent","OpsHeartbeat","BackupRun","AuditLog" RESTART IDENTITY CASCADE`); });

describe("production env validation", () => {
  it("accepts a safe configuration with no errors", () => {
    expect(validateEnv(good).errors).toEqual([]);
    expect(() => assertSafeEnv(good)).not.toThrow();
  });
  it("refuses a live Stripe key without ALLOW_LIVE_STRIPE", () => {
    const r = validateEnv({ ...good, STRIPE_SECRET_KEY: "sk_live_abcdefgh12345678" });
    expect(r.errors.map((e) => e.code)).toContain("LIVE_STRIPE_NOT_ALLOWED");
    expect(() => assertSafeEnv({ ...good, STRIPE_SECRET_KEY: "rk_live_abcdefgh12345678" })).toThrow(UnsafeConfigError);
    expect(validateEnv({ ...good, STRIPE_SECRET_KEY: "sk_live_abcdefgh12345678", ALLOW_LIVE_STRIPE: "true" }).errors).toEqual([]);
    expect(validateEnv({ ...good, STRIPE_SECRET_KEY: "sk_live_abcdefgh12345678", ALLOW_LIVE_STRIPE: "yes" }).errors).not.toEqual([]);
  });
  it("refuses missing or malformed SECRETS_KEY", () => {
    expect(validateEnv({ ...good, SECRETS_KEY: undefined }).errors.map((e) => e.code)).toContain("SECRETS_KEY");
    expect(validateEnv({ ...good, SECRETS_KEY: "abc" }).errors.map((e) => e.code)).toContain("SECRETS_KEY");
  });
  it("refuses default, weak, short or missing admin passwords", () => {
    for (const pw of [undefined, "", "change-me-locally", "password", "short1"]) {
      expect(validateEnv({ ...good, ADMIN_PASSWORD: pw }).errors.map((e) => e.code), String(pw)).toContain("ADMIN_PASSWORD");
    }
  });
  it("refuses an http site URL in production but only warns outside it", () => {
    expect(validateEnv({ ...good, NEXT_PUBLIC_SITE_URL: "http://shop.example.org" }).errors.map((e) => e.code)).toContain("SITE_URL_INSECURE");
    const dev = validateEnv({ NODE_ENV: "development" });
    expect(dev.errors).toEqual([]);
    expect(dev.warnings.length).toBeGreaterThan(0);
  });
});

describe("structured logging", () => {
  it("writes one JSON object per line and redacts secrets by key and by value", () => {
    const lines: string[] = [];
    setLogSink((_l, line) => lines.push(line));
    createLogger({ job: "sync" }).info("hello sk_live_abcdefgh12345678", { password: "hunter2", nested: { apiKey: "zzz", note: "Bearer abcdefghijkl", n: 3 }, db: "postgresql://u:pw@h/db" });
    setLogSink();
    const o = JSON.parse(lines[0]);
    expect(o).toMatchObject({ level: "info", job: "sync", nested: { apiKey: "[redacted]", n: 3 }, password: "[redacted]" });
    expect(lines[0]).not.toMatch(/sk_live_abcdefgh|hunter2|abcdefghijkl|:pw@/);
    expect(typeof o.ts).toBe("string");
  });
  it("redacts inside errors", () => {
    const r = redact(new Error("key whsec_abcdefgh12345678 leaked")) as { message: string };
    expect(r.message).not.toContain("whsec_abc");
  });
});

describe("error capture", () => {
  it("stores, de-duplicates by fingerprint and reopens a resolved error", async () => {
    setLogSink(() => {});
    const e = (n = 12345) => new Error(`order ${n} failed for sk_test_abcdefgh12345678`);
    await captureError(e(), { source: "worker", job: "fulfil" }, db);
    await captureError(e(99999), { source: "worker", job: "fulfil" }, db);
    const rows = await db.errorEvent.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0].count).toBe(2);
    expect(rows[0].message).not.toContain("sk_test_abcdefgh");
    await db.errorEvent.update({ where: { id: rows[0].id }, data: { resolvedAt: new Date() } });
    await captureError(e(), { source: "worker" }, db);
    expect((await db.errorEvent.findFirstOrThrow()).resolvedAt).toBeNull();
    setLogSink();
  });
  it("never throws, even when the database is unusable", async () => {
    setLogSink(() => {});
    const broken = { errorEvent: { upsert: () => Promise.reject(new Error("db down")) } } as never;
    await expect(captureError(new Error("x"), { source: "web" }, broken)).resolves.toBeUndefined();
    setLogSink();
  });
  it("posts to an https ERROR_WEBHOOK_URL once per window and ignores http", async () => {
    setLogSink(() => {});
    const calls: string[] = [];
    const f = (async (u: string) => { calls.push(u); return new Response("ok"); }) as unknown as typeof fetch;
    const boom = () => new Error("boom");
    process.env.ERROR_WEBHOOK_URL = "https://hooks.example.org/x";
    await captureError(boom(), { source: "web" }, db, f);
    await captureError(boom(), { source: "web" }, db, f);
    process.env.ERROR_WEBHOOK_URL = "http://insecure.example.org/x";
    await captureError(new Error("other"), { source: "web" }, db, f);
    delete process.env.ERROR_WEBHOOK_URL;
    expect(calls).toEqual(["https://hooks.example.org/x"]);
    setLogSink();
  });
  it("fingerprints ignore numbers", () => {
    expect(fingerprintOf("a", "E", "order 1")).toBe(fingerprintOf("a", "E", "order 22"));
  });
});

describe("health and readiness", () => {
  it("/api/health answers without touching the database", async () => {
    const body = await healthGET().json();
    expect(body.status).toBe("ok");
  });
  it("readiness is true only when database, migrations, key and config are all fine", async () => {
    const ok = await checkReadiness(db, good);
    expect(ok).toEqual({ ready: true, checks: { database: "ok", migrations: "ok", secretsKey: "ok", config: "ok" } });
    const bad = await checkReadiness(db, { ...good, SECRETS_KEY: undefined });
    expect(bad.ready).toBe(false);
    expect(bad.checks.secretsKey).toBe("fail");
    const down = await checkReadiness({ $queryRaw: () => Promise.reject(new Error("secret host detail")) } as never, good);
    expect(down.ready).toBe(false);
    expect(JSON.stringify(down)).not.toContain("secret host detail");
  });
});

describe("alerts", () => {
  it("reports missing backups, stale worker heartbeat and open errors honestly", async () => {
    const now = new Date();
    let ids = (await collectAlerts(db, good, now)).map((a) => a.id);
    expect(ids).toContain("backup:never");
    expect(ids).toContain("worker:none");
    await db.opsHeartbeat.create({ data: { name: "worker", beatAt: new Date(now.getTime() - 30 * 60_000) } });
    await db.backupRun.create({ data: { kind: "backup", ok: true, startedAt: new Date(now.getTime() - 40 * 3_600_000), finishedAt: new Date(now.getTime() - 40 * 3_600_000) } });
    await db.errorEvent.create({ data: { fingerprint: "f", source: "web", name: "Error", message: "bad" } });
    ids = (await collectAlerts(db, good, now)).map((a) => a.id);
    expect(ids).toContain("worker:stale");
    expect(ids).toContain("backup:stale");
    expect(ids).toContain("errors:open");
    expect(ids).not.toContain("backup:never");
  });
});
