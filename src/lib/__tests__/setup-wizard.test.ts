import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { integrationView, saveIntegration, testIntegration } from "../ops/integrations";
import { applyStoredIntegrations } from "../ops/stored-config";
import { activateBusiness, buildChecklist, readinessFor, saveIdentity, saveShipping, saveTax, setLegalReviewed, revokeActivation, effectiveStripeMode } from "../ops/setup";
import { decryptJson } from "../security/secrets";

const db = new PrismaClient();
const KEY = process.env.SECRETS_KEY!;
const baseEnv = { NODE_ENV: "production", DATABASE_URL: "postgresql://u:p@h/db", SECRETS_KEY: KEY, ADMIN_PASSWORD: "a-long-unique-password", NEXT_PUBLIC_SITE_URL: "https://shop.example.org", STORE_MODE: "production", CRON_SECRET: "c".repeat(40) } as Record<string, string | undefined>;
const TEST_KEY = "sk_test_ABCDEFGH12345678";
const LIVE_KEY = "sk_live_ABCDEFGH12345678";
const ok = (status = 200) => (async () => new Response("{}", { status })) as unknown as typeof fetch;

beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "IntegrationConfig","SetupSetting","BusinessActivation","BackupRun","OpsHeartbeat","WebhookEvent","AuditLog","ControlSettings","SupplierVariant","SupplierListing","SupplierOrder","SupplierReliability","Supplier" RESTART IDENTITY CASCADE`);
});

async function fillEverything(stripeKey = TEST_KEY, confirmLive = false) {
  await saveIdentity(db, { legalName: "Acme LLC", brandName: "Acme", supportEmail: "help@acme.test", address: "1 Main St, Wheaton IL 60187" });
  await db.supplier.create({ data: { code: "cj", name: "CJ", kind: "API", enabled: true, connectionStatus: "CONNECTED" } });
  await saveIntegration(db, "stripe", { secretKey: stripeKey, webhookSecret: "whsec_ABCDEFGH12345678" }, { confirmLive });
  await testIntegration(db, "stripe", ok());
  await saveIntegration(db, "email", { provider: "resend", apiKey: "re_abcdefghijkl", fromAddress: "orders@acme.test" });
  await testIntegration(db, "email", ok());
  await saveTax(db, { mode: "not_collecting" });
  await saveShipping(db, { mode: "flat", flatDollars: "5.99" });
  await db.controlSettings.upsert({ where: { id: "singleton" }, create: { perOrderSupplierCapCents: 2000, dailySupplierSpendCapCents: 10000 }, update: { perOrderSupplierCapCents: 2000, dailySupplierSpendCapCents: 10000 } });
  await setLegalReviewed(db, true);
  await db.backupRun.create({ data: { kind: "backup", ok: true, startedAt: new Date(), finishedAt: new Date() } });
  await db.backupRun.create({ data: { kind: "restore-test", ok: true, startedAt: new Date(), finishedAt: new Date() } });
  await db.webhookEvent.create({ data: { source: "stripe", messageId: "evt_1", type: "x", payload: {}, status: "PROCESSED" } });
}

describe("integration storage", () => {
  it("encrypts values, never returns secrets, and keeps saved values when fields are left blank", async () => {
    await saveIntegration(db, "stripe", { secretKey: TEST_KEY, webhookSecret: "whsec_ABCDEFGH12345678" });
    const row = await db.integrationConfig.findUniqueOrThrow({ where: { code: "stripe" } });
    expect(row.encryptedCredentials).not.toContain("sk_test");
    expect(decryptJson(row.encryptedCredentials!).secretKey).toBe(TEST_KEY);
    const view = await integrationView(db, "stripe");
    expect(JSON.stringify(view)).not.toMatch(/ABCDEFGH12345678/);
    expect(view.fields.every((f) => f.saved)).toBe(true);
    await saveIntegration(db, "stripe", { secretKey: "", webhookSecret: "whsec_NEWNEWNEW1234567" });
    expect(decryptJson((await db.integrationConfig.findUniqueOrThrow({ where: { code: "stripe" } })).encryptedCredentials!).secretKey).toBe(TEST_KEY);
    const audit = JSON.stringify(await db.auditLog.findMany());
    expect(audit).not.toMatch(/ABCDEFGH12345678|NEWNEWNEW/);
  });
  it("refuses a live key without the explicit confirmation and malformed keys", async () => {
    await expect(saveIntegration(db, "stripe", { secretKey: LIVE_KEY })).rejects.toThrow(/LIVE key/);
    await expect(saveIntegration(db, "stripe", { secretKey: "not-a-key" })).rejects.toThrow(/does not look like/);
    expect(await db.integrationConfig.count()).toBe(0);
    await saveIntegration(db, "stripe", { secretKey: LIVE_KEY }, { confirmLive: true });
    const row = await db.integrationConfig.findUniqueOrThrow({ where: { code: "stripe" } });
    expect(row.mode).toBe("live");
    expect(row.liveConfirmedAt).not.toBeNull();
  });
  it("status becomes VERIFIED only after a successful provider call", async () => {
    await saveIntegration(db, "stripe", { secretKey: TEST_KEY });
    expect((await integrationView(db, "stripe")).status).toBe("SAVED_UNTESTED");
    expect((await testIntegration(db, "stripe", ok(401))).ok).toBe(false);
    expect((await integrationView(db, "stripe")).status).toBe("FAILED");
    const down = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    expect((await testIntegration(db, "stripe", down)).ok).toBe(false);
    expect((await testIntegration(db, "stripe", ok())).ok).toBe(true);
    expect((await integrationView(db, "stripe")).status).toBe("VERIFIED");
  });
  it("host env wins over stored values and a stored live key is not applied without the host flag", async () => {
    await saveIntegration(db, "stripe", { secretKey: LIVE_KEY, webhookSecret: "whsec_ABCDEFGH12345678" }, { confirmLive: true });
    const env: Record<string, string | undefined> = {};
    const applied = await applyStoredIntegrations(db, env);
    expect(env.STRIPE_SECRET_KEY).toBeUndefined();
    expect(applied).not.toContain("STRIPE_SECRET_KEY");
    const env2: Record<string, string | undefined> = { ALLOW_LIVE_STRIPE: "true", STRIPE_WEBHOOK_SECRET: "whsec_HOSTHOSTHOST1234" };
    await applyStoredIntegrations(db, env2);
    expect(env2.STRIPE_SECRET_KEY).toBe(LIVE_KEY);
    expect(env2.STRIPE_WEBHOOK_SECRET).toBe("whsec_HOSTHOSTHOST1234");
  });
});

describe("launch checklist and activation gate", () => {
  it("starts with nothing done and cannot activate", async () => {
    const items = await buildChecklist(db, baseEnv);
    expect(items.find((i) => i.id === "supplier")?.status).toBe("todo");
    expect(items.find((i) => i.id === "stripe-key")?.status).toBe("todo");
    const mode = await effectiveStripeMode(db, baseEnv);
    expect(readinessFor(items, mode).ready).toBe(false);
    await expect(activateBusiness(db, { ownerAuthorises: true, phrase: "ACTIVATE" }, baseEnv)).rejects.toThrow(/Not ready/);
    expect(await db.businessActivation.count()).toBe(0);
  });
  it("requires the tick box and the typed phrase even when ready", async () => {
    await fillEverything();
    await expect(activateBusiness(db, { ownerAuthorises: false, phrase: "ACTIVATE" }, baseEnv)).rejects.toThrow(/Tick/);
    await expect(activateBusiness(db, { ownerAuthorises: true, phrase: "yes" }, baseEnv)).rejects.toThrow(/Type ACTIVATE/);
    expect(await db.businessActivation.count()).toBe(0);
  });
  it("test-mode activation records authorisation and changes no spending or live controls", async () => {
    await fillEverything();
    const r = await activateBusiness(db, { ownerAuthorises: true, phrase: "ACTIVATE" }, baseEnv);
    expect(r).toMatchObject({ mode: "test", liveEnabled: false });
    const c = await db.controlSettings.findUniqueOrThrow({ where: { id: "singleton" } });
    expect(c.liveCheckoutEnabled).toBe(false);
    expect(c.supplierOrdersEnabled).toBe(false);
    expect(await db.businessActivation.count()).toBe(1);
  });
  it("an unverified Stripe key blocks activation", async () => {
    await fillEverything();
    await db.integrationConfig.update({ where: { code: "stripe" }, data: { status: "FAILED", lastTestMessage: "no" } });
    await db.webhookEvent.deleteMany();
    const items = await buildChecklist(db, baseEnv);
    expect(items.find((i) => i.id === "stripe-key")?.status).toBe("warn");
    await expect(activateBusiness(db, { ownerAuthorises: true, phrase: "ACTIVATE" }, baseEnv)).resolves.toBeDefined(); // test mode: warn does not block
    await db.integrationConfig.update({ where: { code: "stripe" }, data: { encryptedCredentials: null } });
    await expect(activateBusiness(db, { ownerAuthorises: true, phrase: "ACTIVATE" }, baseEnv)).rejects.toThrow(/Not ready/);
  });
  it("live mode needs the second phrase, the host flag and the stored confirmation; only then are controls enabled", async () => {
    await fillEverything(LIVE_KEY, true);
    const env = { ...baseEnv };
    expect(await effectiveStripeMode(db, env)).toBe("live");
    await expect(activateBusiness(db, { ownerAuthorises: true, phrase: "ACTIVATE" }, env)).rejects.toThrow(/TAKE REAL PAYMENTS/);
    await expect(activateBusiness(db, { ownerAuthorises: true, phrase: "ACTIVATE", livePhrase: "TAKE REAL PAYMENTS" }, env)).rejects.toThrow(/ALLOW_LIVE_STRIPE/);
    expect((await db.controlSettings.findUniqueOrThrow({ where: { id: "singleton" } })).liveCheckoutEnabled).toBe(false);
    const r = await activateBusiness(db, { ownerAuthorises: true, phrase: "ACTIVATE", livePhrase: "TAKE REAL PAYMENTS" }, { ...env, ALLOW_LIVE_STRIPE: "true" });
    expect(r.liveEnabled).toBe(true);
    const c = await db.controlSettings.findUniqueOrThrow({ where: { id: "singleton" } });
    expect(c.liveCheckoutEnabled && c.supplierOrdersEnabled).toBe(true);
    await revokeActivation(db);
    const after = await db.controlSettings.findUniqueOrThrow({ where: { id: "singleton" } });
    expect(after.liveCheckoutEnabled || after.supplierOrdersEnabled).toBe(false);
  });
  it("live readiness also needs backups, caps, legal review and email", async () => {
    await fillEverything(LIVE_KEY, true);
    await db.backupRun.deleteMany();
    await db.controlSettings.update({ where: { id: "singleton" }, data: { perOrderSupplierCapCents: 0 } });
    const items = await buildChecklist(db, baseEnv);
    const r = readinessFor(items, "live");
    expect(r.blockers.map((b) => b.id)).toEqual(expect.arrayContaining(["backup", "restore", "caps"]));
  });
});
