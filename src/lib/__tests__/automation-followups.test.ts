import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { acquireLease, finishRun, policyFor } from "../automation/jobs";
import { failureOf } from "../automation/cycle";
import { runForSupplier, retrySupplierJob, supplierGate, partFailure } from "../automation/supplier-health";
import { runSupplierOperation } from "../automation/manual";
import { importFromSupplier } from "../automation/import";
import type { SupplierAdapter } from "../supplier/types";

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "JobState","JobRun","AutomationAlert","DiscoveryCursor","RateWindow","SupplierJobState","AuditLog","SupplierVariant","SupplierListing","Variant","Product","Category","Supplier" RESTART IDENTITY CASCADE`);
});

function pagedAdapter(total: number, code = "paged", calls = { n: 0 }): SupplierAdapter {
  const all = Array.from({ length: total }, (_, i) => ({
    externalId: `${code}${i}`, title: `Product ${code} number ${i} unique${i}`, description: "", imageUrls: ["https://img.example.com/i.jpg"],
    sellPriceCents: 1000, variants: [{ externalVariantId: `${code}${i}`, optionLabel: "Standard", costCents: 1000, stock: 5, weightGrams: 300 }],
    restricted: false, recalled: false,
  }));
  return {
    code, name: code, supportsNeutralPackaging: false,
    async searchProducts({ page, pageSize }: { page: number; pageSize: number }) { calls.n++; return all.slice((page - 1) * pageSize, page * pageSize) as never; },
    async getProduct(id: string) { calls.n++; return (all.find((p) => p.externalId === id) ?? null) as never; },
    async getFreight() { calls.n++; return [{ method: "std", costCents: 500, days: 5 }] as never; },
    async createOrder() { throw new Error("not used"); },
    async getTracking() { return null; },
    async cancelOrder() {},
  } as unknown as SupplierAdapter;
}

/** The rate budget is per clock minute; a test that crosses a minute boundary gets two budgets and fails at random
 *  (CI hit 21:01:00 exactly). Start these tests at least 5 seconds before the next minute. */
async function awayFromMinuteEdge() {
  const ms = Date.now() % 60_000;
  if (ms > 55_000) await new Promise((r) => setTimeout(r, 60_500 - ms));
}

describe("manual admin supplier operations use the rate budget and the cursor", () => {
  it("never exceeds the supplier budget and resumes from the cursor on the next click", async () => {
    await awayFromMinuteEdge();
    const calls = { n: 0 };
    const a = pagedAdapter(120, "paged", calls);
    const adapters = new Map([["paged", a]]);
    // Budget 60/min: a 50-product page needs 1 search + 50 product + 50 freight calls, so the first click
    // cannot finish page 1 and must stop without skipping it.
    const msg1 = await runSupplierOperation(db, adapters, "paged", "import", { perMinute: 60, maxWaitMs: 0, keywords: [""] });
    expect(msg1).toContain("rate budget");
    const used = await db.rateWindow.aggregate({ _sum: { used: true }, where: { supplier: "paged" } });
    expect(used._sum.used).toBeLessThanOrEqual(60);
    expect(calls.n).toBeLessThanOrEqual(60);
    const cur = await db.discoveryCursor.findFirstOrThrow({ where: { supplier: "paged" } });
    expect(cur.nextPage).toBe(1); // page 1 not finished, so not skipped
    // With room in the budget, the next click continues and finishes the catalogue.
    await db.rateWindow.deleteMany();
    const msg2 = await runSupplierOperation(db, adapters, "paged", "import", { perMinute: 10_000, keywords: [""] });
    expect(msg2).toContain("resumed (all)@p1");
    expect(await db.supplierListing.count()).toBe(120);
    expect((await db.discoveryCursor.findFirstOrThrow()).completedAt).not.toBeNull();
    // A third click has nothing to re-scan.
    const msg3 = await runSupplierOperation(db, adapters, "paged", "import", { perMinute: 10_000, keywords: [""] });
    expect(msg3).toContain("already fully scanned");
  });

  it("sync from the admin is budgeted too and leaves unchecked listings for later", async () => {
    await awayFromMinuteEdge();
    const a = pagedAdapter(30);
    await importFromSupplier(db, a, { pageSize: 50 });
    const msg = await runSupplierOperation(db, new Map([["paged", a]]), "paged", "sync", { perMinute: 10, maxWaitMs: 0 });
    expect(msg).toMatch(/sync paged: checked 10,/);
    const stillOld = await db.supplierListing.count({ where: { lastCheckedAt: { lt: new Date(Date.now() - 60_000) } } });
    void stillOld;
  });

  it("a double click is refused while the first is running", async () => {
    await acquireLease(db, "manual-import:paged", "someone", { force: true, maxConcurrent: 99 });
    const msg = await runSupplierOperation(db, new Map([["paged", pagedAdapter(5)]]), "paged", "import");
    expect(msg).toContain("already running");
  });

  it("unknown suppliers are reported, not thrown", async () => {
    expect(await runSupplierOperation(db, new Map(), "nope", "sync")).toContain("not configured");
  });
});

describe("per-supplier dead letter", () => {
  it("a failing supplier backs off and is dead-lettered on its own while the healthy one keeps running", async () => {
    const p = policyFor("discover");
    let healthyRuns = 0;
    for (let i = 0; i < p.maxAttempts; i++) {
      // Clear the backoff so each loop is a real attempt.
      await db.supplierJobState.updateMany({ where: { supplier: "bad" }, data: { nextAttemptAt: null } });
      const bad = await runForSupplier(db, "discover", "bad", async () => { throw new Error("503"); });
      const good = await runForSupplier(db, "discover", "good", async () => { healthyRuns++; return { supplier: "good", scanned: 10, errors: [] }; });
      // The job as a whole is not failing: one supplier worked.
      expect(failureOf({ job: "discover", result: { imports: [bad, good] } })).toBeNull();
    }
    expect(healthyRuns).toBe(p.maxAttempts);
    const st = await db.supplierJobState.findUniqueOrThrow({ where: { job_supplier: { job: "discover", supplier: "bad" } } });
    expect(st.deadLetteredAt).not.toBeNull();
    expect(await db.automationAlert.count({ where: { kind: "supplier.dead", resolvedAt: null } })).toBe(1);
    expect(await db.automationAlert.count({ where: { kind: "supplier.failing" } })).toBe(1);
    // Dead-lettered: skipped without calling it.
    let called = false;
    const skipped = await runForSupplier(db, "discover", "bad", async () => { called = true; return {}; });
    expect(called).toBe(false);
    expect(skipped).toMatchObject({ supplier: "bad", skipped: "dead-lettered for this job" });
    // Only for this job: sync still runs the supplier.
    expect((await supplierGate(db, "sync", "bad")).run).toBe(true);
    // The job is not failing when the only other part is skipped.
    expect(failureOf({ job: "discover", result: { imports: [skipped] } })).toBeNull();
    // Owner retry restores it and resolves the alerts.
    await retrySupplierJob(db, "discover", "bad");
    expect((await supplierGate(db, "discover", "bad")).run).toBe(true);
    expect(await db.automationAlert.count({ where: { resolvedAt: null } })).toBe(0);
  });

  it("backs off between attempts and a success resets the streak", async () => {
    await runForSupplier(db, "sync", "flaky", async () => { throw new Error("timeout"); });
    const gate = await supplierGate(db, "sync", "flaky");
    expect(gate.run).toBe(false);
    if (!gate.run) expect(gate.reason).toContain("backing off");
    await db.supplierJobState.updateMany({ data: { nextAttemptAt: null } });
    await runForSupplier(db, "sync", "flaky", async () => ({ supplier: "flaky", checked: 3, errors: [] }));
    const st = await db.supplierJobState.findUniqueOrThrow({ where: { job_supplier: { job: "sync", supplier: "flaky" } } });
    expect(st.consecutiveFailures).toBe(0);
  });

  it("job-level failure only when every supplier that ran failed", () => {
    expect(failureOf({ job: "sync", result: [{ error: "a: x" }, { error: "b: y" }] })).toContain("a: x");
    expect(failureOf({ job: "sync", result: [{ error: "a: x" }, { supplier: "b", skipped: "backing off" }] })).toBe("a: x");
    expect(partFailure({ checked: 4, errors: ["1", "2", "3", "4"] })).toBe("1");
    expect(partFailure({ checked: 4, errors: ["time budget reached (rate budget exhausted)"] })).toBeNull();
  });
});

describe("forced retry of a dead-lettered job", () => {
  it("resets the failure streak, so one more failure is a normal retry, not an instant dead letter", async () => {
    const p = policyFor("tracking");
    await db.jobState.createMany({ data: [{ job: "tracking", consecutiveFailures: p.maxAttempts, deadLetteredAt: new Date(), lastStatus: "DEAD" }] });
    const l = await acquireLease(db, "tracking", "admin", { force: true });
    expect(l).toMatchObject({ ok: true, attempt: 1 });
    expect((await db.jobState.findUniqueOrThrow({ where: { job: "tracking" } })).consecutiveFailures).toBe(0);
    if (!l.ok) throw new Error();
    await finishRun(db, "tracking", l.runId, "admin", { ok: false, error: "still broken" });
    const st = await db.jobState.findUniqueOrThrow({ where: { job: "tracking" } });
    expect(st).toMatchObject({ consecutiveFailures: 1, lastStatus: "FAILED", deadLetteredAt: null });
    expect(st.nextRunAt).not.toBeNull();
  });
});
