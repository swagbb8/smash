import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import {
  acquireLease, backoffDelayMs, dueJobs, finishRun, heartbeat, JOB_POLICIES, policyFor, recoverStaleLeases,
  retryDeadJob, runLeased, setPaused,
} from "../automation/jobs";
import { failureOf, runWatchdog } from "../automation/cycle";
import { runManagedJob, runDueJobs } from "../automation/scheduler";
import { startWorker } from "../automation/worker-loop";
import { importFromSupplier } from "../automation/import";
import { syncSupplierInventory } from "../automation/sync";
import { detectStuckOrders } from "../automation/stuck";
import { supplierRatePerMinute, takeBudget, withRateBudget } from "../automation/rate";
import { POST as cronPost, GET as cronGet } from "../../app/api/cron/route";
import type { SupplierAdapter } from "../supplier/types";

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
const T0 = new Date("2026-12-06T10:00:00Z");
const at = (ms: number) => new Date(T0.getTime() + ms);
const MIN = 60_000;

beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "JobState","JobRun","AutomationAlert","DiscoveryCursor","RateWindow","AuditLog","OrderEvent","SupplierOrder","OrderItem","Order","SupplierVariant","SupplierListing","Variant","Product","Category","SupplierReliability","Supplier","ControlSettings" RESTART IDENTITY CASCADE`);
});

describe("backoff timing", () => {
  it("doubles each attempt, caps, and keeps jitter inside [half, full]", () => {
    const lo = () => 0, hi = () => 0.999999;
    expect(backoffDelayMs(1, 30_000, 600_000, lo)).toBe(15_000);
    expect(backoffDelayMs(1, 30_000, 600_000, hi)).toBe(30_000);
    expect(backoffDelayMs(2, 30_000, 600_000, hi)).toBe(60_000);
    expect(backoffDelayMs(3, 30_000, 600_000, hi)).toBe(120_000);
    expect(backoffDelayMs(4, 30_000, 600_000, lo)).toBe(120_000);
    expect(backoffDelayMs(20, 30_000, 600_000, hi)).toBe(600_000);
    expect(backoffDelayMs(20, 30_000, 600_000, lo)).toBe(300_000);
    for (let i = 0; i < 200; i++) {
      const d = backoffDelayMs(3, 30_000, 600_000);
      expect(d).toBeGreaterThanOrEqual(60_000);
      expect(d).toBeLessThanOrEqual(120_000);
    }
  });

  it("schedules the retry after a failure at the backed-off time and counts the streak", async () => {
    const p = policyFor("sync");
    for (let n = 1; n <= 3; n++) {
      const now = at(n * 100 * MIN);
      const l = await acquireLease(db, "sync", "w1", { now });
      expect(l.ok && l.attempt).toBe(n);
      if (!l.ok) throw new Error("no lease");
      await finishRun(db, "sync", l.runId, "w1", { ok: false, error: "boom" }, { now, rng: () => 1 });
      const st = await db.jobState.findUniqueOrThrow({ where: { job: "sync" } });
      expect(st.consecutiveFailures).toBe(n);
      expect(st.nextRunAt!.getTime()).toBe(now.getTime() + backoffDelayMs(n, p.backoffBaseMs, p.backoffCapMs, () => 1));
    }
  });
});

describe("lease contention", () => {
  it("lets exactly one of many simultaneous callers run the same job", async () => {
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => acquireLease(db, "fulfil", `w${i}`, { now: T0 })));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok).every((r) => !r.ok && r.reason === "locked")).toBe(true);
    expect(await db.jobRun.count({ where: { job: "fulfil", status: "RUNNING" } })).toBe(1);
  });

  it("limits how many different jobs run at once", async () => {
    const jobs = ["fulfil", "sync", "tracking", "reprice", "retry"];
    const results = await Promise.all(jobs.map((j) => acquireLease(db, j, "w", { now: T0, maxConcurrent: 2 })));
    expect(results.filter((r) => r.ok)).toHaveLength(2);
    expect(results.filter((r) => !r.ok && r.reason === "concurrency-limit")).toHaveLength(3);
  });

  it("a heartbeat renews the lease; a stale holder cannot finish after takeover", async () => {
    const a = await acquireLease(db, "sync", "A", { now: T0 });
    if (!a.ok) throw new Error();
    const lease = policyFor("sync").leaseMs;
    expect(await heartbeat(db, "sync", a.runId, "A", at(lease - 1000))).toBe(true);
    // Renewed from lease-1s, so at T0+lease+1s it is still held.
    expect((await acquireLease(db, "sync", "B", { now: at(lease + 1000) })).ok).toBe(false);
    // Past the renewed expiry B takes over; A's late finish is refused and A cannot heartbeat.
    const b = await acquireLease(db, "sync", "B", { now: at(2 * lease + 5000) });
    expect(b.ok).toBe(true);
    expect(await heartbeat(db, "sync", a.runId, "A", at(2 * lease + 6000))).toBe(false);
    expect((await finishRun(db, "sync", a.runId, "A", { ok: true }, { now: at(2 * lease + 7000) })).lost).toBe(true);
  });
});

describe("crash mid-job recovery", () => {
  it("abandons the dead run, charges a failure, alerts, and the next caller runs the job", async () => {
    const crashed = await acquireLease(db, "discover", "dead-worker", { now: T0 });
    if (!crashed.ok) throw new Error();
    // The process dies here: no heartbeat, no finish. Before expiry nobody can take over.
    const lease = policyFor("discover").leaseMs;
    expect((await acquireLease(db, "discover", "w2", { now: at(lease - 1) })).ok).toBe(false);
    const next = await acquireLease(db, "discover", "w2", { now: at(lease + 1), rng: () => 0 });
    expect(next).toMatchObject({ ok: true, recovered: true, attempt: 2 });
    const old = await db.jobRun.findUniqueOrThrow({ where: { id: crashed.runId } });
    expect(old.status).toBe("ABANDONED");
    expect(old.error).toContain("lease expired");
    expect(await db.automationAlert.count({ where: { kind: "lease.recovered", resolvedAt: null } })).toBe(1);
    // Completing the recovered run clears the failure streak and resolves the alert.
    if (!next.ok) throw new Error();
    await finishRun(db, "discover", next.runId, "w2", { ok: true, result: { ok: 1 } }, { now: at(lease + 60_000) });
    const st = await db.jobState.findUniqueOrThrow({ where: { job: "discover" } });
    expect(st).toMatchObject({ consecutiveFailures: 0, lastStatus: "SUCCEEDED", leaseOwner: null });
    expect(await db.automationAlert.count({ where: { resolvedAt: null } })).toBe(0);
  });

  it("recoverStaleLeases frees an expired lease without running anything", async () => {
    await acquireLease(db, "tracking", "dead", { now: T0 });
    expect(await recoverStaleLeases(db, at(policyFor("tracking").leaseMs + 1))).toEqual(["tracking"]);
    const st = await db.jobState.findUniqueOrThrow({ where: { job: "tracking" } });
    expect(st.leaseOwner).toBeNull();
    expect(st.consecutiveFailures).toBe(1);
    expect(await recoverStaleLeases(db, at(policyFor("tracking").leaseMs + 2))).toEqual([]);
  });

  it("a job that throws is recorded as failed and releases its lease", async () => {
    const r = await runLeased(db, "retry", "w", async () => { throw new Error("db down"); }, { rng: () => 0 });
    expect(r).toMatchObject({ status: "failed", error: "db down" });
    const st = await db.jobState.findUniqueOrThrow({ where: { job: "retry" } });
    expect(st).toMatchObject({ leaseOwner: null, consecutiveFailures: 1, lastError: "db down" });
    expect(st.nextRunAt!.getTime()).toBeGreaterThan(Date.now());
  });
});

describe("retries, dead letter, pause and alerts", () => {
  async function failTimes(job: string, n: number) {
    for (let i = 1; i <= n; i++) {
      const now = at(i * 1000 * MIN);
      const l = await acquireLease(db, job, "w", { now, force: false });
      if (!l.ok) return l;
      await finishRun(db, job, l.runId, "w", { ok: false, error: `fail ${i}` }, { now, rng: () => 0 });
    }
    return null;
  }

  it("alerts after repeated failures, dead-letters at the limit, and stops automatic runs", async () => {
    const p = policyFor("fulfil");
    await failTimes("fulfil", p.alertAfter);
    expect(await db.automationAlert.count({ where: { kind: "job.failing", resolvedAt: null } })).toBe(1);
    expect(await db.automationAlert.count({ where: { kind: "job.dead" } })).toBe(0);
    await failTimes("fulfil", 0);
    for (let i = p.alertAfter + 1; i <= p.maxAttempts; i++) {
      const now = at(i * 1000 * MIN);
      const l = await acquireLease(db, "fulfil", "w", { now });
      if (!l.ok) throw new Error(l.reason);
      await finishRun(db, "fulfil", l.runId, "w", { ok: false, error: `fail ${i}` }, { now, rng: () => 0 });
    }
    const st = await db.jobState.findUniqueOrThrow({ where: { job: "fulfil" } });
    expect(st.deadLetteredAt).not.toBeNull();
    expect(st.nextRunAt).toBeNull();
    expect(st.lastStatus).toBe("DEAD");
    const dead = await db.automationAlert.findFirstOrThrow({ where: { kind: "job.dead" } });
    expect(dead.message).toContain("dead-lettered");
    const failing = await db.automationAlert.findMany({ where: { kind: "job.failing" } });
    expect(failing).toHaveLength(1); // one alert, many occurrences
    expect(failing[0].occurrences).toBeGreaterThan(1);
    expect(await dueJobs(db, ["fulfil"], at(99_999 * MIN))).toEqual([]);
    expect(await acquireLease(db, "fulfil", "w", { now: at(99_999 * MIN) })).toEqual({ ok: false, reason: "dead-lettered" });
    // Owner retry puts it back in rotation.
    await retryDeadJob(db, "fulfil");
    expect(await dueJobs(db, ["fulfil"])).toEqual(["fulfil"]);
    expect((await acquireLease(db, "fulfil", "w")).ok).toBe(true);
    expect(await db.automationAlert.count({ where: { kind: "job.dead", resolvedAt: null } })).toBe(0);
  });

  it("a manual (forced) run works on a dead-lettered or paused job, but never on a held lease", async () => {
    await db.jobState.createMany({ data: [{ job: "sync", paused: true, deadLetteredAt: T0 }] });
    expect(await acquireLease(db, "sync", "w")).toMatchObject({ ok: false });
    const forced = await acquireLease(db, "sync", "admin", { force: true });
    expect(forced.ok).toBe(true);
    expect(await acquireLease(db, "sync", "admin2", { force: true })).toEqual({ ok: false, reason: "locked" });
  });

  it("pause stops scheduling and resume restores it", async () => {
    await setPaused(db, "tracking", true);
    expect(await dueJobs(db, ["tracking", "sync"])).toEqual(["sync"]);
    expect(await acquireLease(db, "tracking", "w")).toEqual({ ok: false, reason: "paused" });
    await setPaused(db, "tracking", false);
    expect((await dueJobs(db, ["tracking"]))).toEqual(["tracking"]);
  });

  it("success schedules the next run one interval later and resolves open alerts", async () => {
    await failTimes("sync", policyFor("sync").alertAfter);
    const now = at(5000 * MIN);
    const l = await acquireLease(db, "sync", "w", { now });
    if (!l.ok) throw new Error();
    await finishRun(db, "sync", l.runId, "w", { ok: true, result: { n: 1 } }, { now });
    const st = await db.jobState.findUniqueOrThrow({ where: { job: "sync" } });
    expect(st.nextRunAt!.getTime()).toBe(now.getTime() + JOB_POLICIES.sync.intervalMs);
    expect(st.consecutiveFailures).toBe(0);
    expect(await db.automationAlert.count({ where: { resolvedAt: null } })).toBe(0);
  });
});

describe("managed runs", () => {
  it("emergency shutdown (kill switch) stops every job except the watchdog", async () => {
    await db.controlSettings.upsert({ where: { id: "singleton" }, update: { emergencyShutdown: true }, create: { id: "singleton", emergencyShutdown: true } });
    const r = await runManagedJob("fulfil", { owner: "t", trigger: "manual", db });
    expect(r).toMatchObject({ status: "skipped", reason: "emergency shutdown active" });
    expect(await db.jobRun.count()).toBe(0);
    expect((await runManagedJob("watchdog", { owner: "t", trigger: "manual", db })).status).toBe("succeeded");
  });

  it("a total failure result is retried with backoff instead of counted as success", async () => {
    const r = await runManagedJob("sync", { owner: "t", trigger: "manual", db, run: async () => ({ job: "sync", result: [{ error: "cj: 503" }, { error: "mock: down" }] }) as never });
    expect(r).toMatchObject({ status: "failed" });
    expect((await db.jobState.findUniqueOrThrow({ where: { job: "sync" } })).consecutiveFailures).toBe(1);
    const ok = await runManagedJob("tracking", { owner: "t", trigger: "manual", db, run: async () => ({ job: "tracking", result: [{ error: "cj: 503" }, { supplier: "mock", checked: 0, errors: [] }] }) as never });
    expect(ok.status).toBe("succeeded");
  });

  it("failureOf: partial failures are not failures", () => {
    expect(failureOf({ job: "sync", result: [{ error: "a" }] })).toBe("a");
    expect(failureOf({ job: "sync", result: [{ error: "a" }, { checked: 3, errors: [] }] })).toBeNull();
    expect(failureOf({ job: "discover", result: { imports: [{ scanned: 0, errors: [{ message: "search failed: x" }] }] } })).toContain("search failed");
    expect(failureOf({ job: "discover", result: { imports: [{ scanned: 5, errors: [{ message: "search failed: x" }] }] } })).toBeNull();
    expect(failureOf({ job: "sync", skipped: "x" })).toBeNull();
  });

  it("runDueJobs runs due jobs once and leaves them not due afterwards", async () => {
    const seen: string[] = [];
    const run = (async (job: string) => { seen.push(job); return { job, result: [] }; }) as never;
    const first = await runDueJobs({ owner: "t", trigger: "cron", budgetMs: 60_000, db, jobs: ["fulfil", "sync"], run });
    expect(first.map((r) => r.status)).toEqual(["succeeded", "succeeded"]);
    const second = await runDueJobs({ owner: "t", trigger: "cron", budgetMs: 60_000, db, jobs: ["fulfil", "sync"], run });
    expect(second).toEqual([]);
    expect(seen.sort()).toEqual(["fulfil", "sync"]);
  });

  it("the worker loop starts due jobs, never duplicates a running one, and stops gracefully", async () => {
    const w = startWorker({ db, autoPoll: false, jobs: ["watchdog"] });
    const started = await w.poll();
    expect(started).toEqual(["watchdog"]);
    expect(await w.poll()).toEqual([]); // already in flight, or not due again
    expect(await w.stop(10_000)).toEqual([]);
    expect((await db.jobState.findUniqueOrThrow({ where: { job: "watchdog" } })).lastStatus).toBe("SUCCEEDED");
  });
});

describe("cron endpoint auth", () => {
  const good = "g".repeat(40);
  const req = (auth?: string, url = "http://localhost/api/cron?mode=watchdog", method = "POST") =>
    new Request(url, { method, headers: auth ? { authorization: auth } : {} });

  it("refuses missing, wrong and short secrets", async () => {
    process.env.CRON_SECRET = good;
    expect((await cronPost(req())).status).toBe(401);
    expect((await cronPost(req("Bearer nope"))).status).toBe(401);
    expect((await cronGet(req(undefined, undefined, "GET"))).status).toBe(401);
    process.env.CRON_SECRET = "short-secret"; // under 32 chars: refused even with the matching header
    expect((await cronPost(req("Bearer short-secret"))).status).toBe(401);
    delete process.env.CRON_SECRET;
    expect((await cronPost(req("Bearer undefined"))).status).toBe(401);
    expect(await db.jobRun.count()).toBe(0); // nothing ran for any refused call
  });

  it("runs with the right secret, rejects unknown modes, and a repeat call is a safe no-op", async () => {
    process.env.CRON_SECRET = good;
    const r = await cronPost(req(`Bearer ${good}`));
    expect(r.status).toBe(200);
    expect((await r.json()).out[0]).toMatchObject({ job: "watchdog", status: "succeeded" });
    expect((await cronPost(req(`Bearer ${good}`, "http://localhost/api/cron?mode=bogus"))).status).toBe(400);
    const due = await cronGet(req(`Bearer ${good}`, "http://localhost/api/cron?mode=due", "GET"));
    expect(due.status).toBe(200);
    const again = await (await cronGet(req(`Bearer ${good}`, "http://localhost/api/cron?mode=due", "GET"))).json();
    expect(again.out).toEqual([]); // everything ran a moment ago, so nothing is due
  });

  it("never starts the long jobs (discover, sync, recalls) from a short cron request unless allowed", async () => {
    process.env.CRON_SECRET = good;
    await db.jobRun.deleteMany();
    await db.jobState.deleteMany();
    const out = (await (await cronPost(req(`Bearer ${good}`, "http://localhost/api/cron?mode=due"))).json()).out as { job: string }[];
    const ran = new Set(out.map((o) => o.job));
    for (const long of ["discover", "sync", "recalls"]) expect(ran.has(long)).toBe(false);
    expect(ran.has("watchdog")).toBe(true);
  });
});

/** Adapter with N products, counting the pages it is asked for. */
function pagedAdapter(total: number, pagesSeen: number[] = []): SupplierAdapter {
  const all = Array.from({ length: total }, (_, i) => ({
    externalId: `P${i}`, title: `Product number ${i} unique${i}`, description: "", imageUrls: ["https://img.example.com/i.jpg"],
    sellPriceCents: 1000, variants: [{ externalVariantId: `P${i}`, optionLabel: "Standard", costCents: 1000, stock: 5, weightGrams: 300 }],
    restricted: false, recalled: false,
  }));
  return {
    code: "paged", name: "Paged", supportsNeutralPackaging: false,
    async searchProducts({ page, pageSize }: { page: number; pageSize: number }) { pagesSeen.push(page); return all.slice((page - 1) * pageSize, page * pageSize) as never; },
    async getProduct(id: string) { return (all.find((p) => p.externalId === id) ?? null) as never; },
    async getFreight() { return [{ method: "std", costCents: 500, days: 5 }] as never; },
    async createOrder() { throw new Error("not used"); },
    async getTracking() { return null; },
    async cancelOrder() {},
  } as unknown as SupplierAdapter;
}

describe("discovery cursor", () => {
  it("resumes where the last run stopped and never re-reads finished pages", async () => {
    const seen: number[] = [];
    const a = pagedAdapter(120, seen);
    const r1 = await importFromSupplier(db, a, { pageSize: 50, resume: true, maxPages: 1 });
    expect(r1.scanned).toBe(50);
    expect(r1.complete).toBe(false);
    expect(await db.discoveryCursor.findFirstOrThrow()).toMatchObject({ nextPage: 2, scanned: 50, completedAt: null });
    const r2 = await importFromSupplier(db, a, { pageSize: 50, resume: true, maxPages: 1 });
    expect(r2.resumedFrom).toEqual({ "": 2 });
    expect(r2.scanned).toBe(50);
    const r3 = await importFromSupplier(db, a, { pageSize: 50, resume: true });
    expect(r3.resumedFrom).toEqual({ "": 3 });
    expect(r3.scanned).toBe(20);
    expect(seen).toEqual([1, 2, 3, 4]); // 4 is the empty page that ends the pass; page 1 was never read twice
    expect(await db.supplierListing.count()).toBe(120);
    const cur = await db.discoveryCursor.findFirstOrThrow();
    expect(cur.completedAt).not.toBeNull();
    expect(cur.passes).toBe(1);
    // A finished pass is not repeated until the rescan interval has passed.
    seen.length = 0;
    const r4 = await importFromSupplier(db, a, { pageSize: 50, resume: true });
    expect(r4.scanned).toBe(0);
    expect(seen).toEqual([]);
    const r5 = await importFromSupplier(db, a, { pageSize: 50, resume: true, rescanAfterMs: 0 });
    expect(r5.scanned).toBe(120);
    expect(seen[0]).toBe(1);
  });

  it("stays on the failed page when the supplier errors, then continues after it recovers", async () => {
    const healthy = pagedAdapter(80);
    let down = false;
    const flaky = { ...healthy, searchProducts: async (q: { page: number; pageSize: number }) => { if (down && q.page === 2) throw new Error("reset"); return healthy.searchProducts(q); } } as SupplierAdapter;
    await importFromSupplier(db, flaky, { pageSize: 50, resume: true, maxPages: 1 });
    down = true;
    const r = await importFromSupplier(db, flaky, { pageSize: 50, resume: true });
    expect(r.errors[0].message).toContain("search failed");
    expect((await db.discoveryCursor.findFirstOrThrow()).nextPage).toBe(2);
    down = false;
    const r2 = await importFromSupplier(db, flaky, { pageSize: 50, resume: true });
    expect(r2.resumedFrom).toEqual({ "": 2 });
    expect(await db.supplierListing.count()).toBe(80);
  });

  it("a deadline stops the run and saves progress", async () => {
    const r = await importFromSupplier(db, pagedAdapter(100), { pageSize: 50, resume: true, deadline: Date.now() - 1 });
    expect(r.scanned).toBe(0);
    expect(r.complete).toBe(false);
    expect((await db.discoveryCursor.findFirstOrThrow()).nextPage).toBe(1);
  });

  it("sync refreshes the oldest-checked listings first and a budget-limited run leaves the rest for the next", async () => {
    const a = pagedAdapter(30);
    await importFromSupplier(db, a, { pageSize: 50 });
    const first = await syncSupplierInventory(db, a, undefined, { batchSize: 10, deadline: Date.now() - 1 });
    expect(first.checked).toBe(0);
    const full = await syncSupplierInventory(db, a, undefined, { batchSize: 10 });
    expect(full.checked).toBe(30);
    expect(full.errors).toEqual([]);
    // Nothing changed at the supplier, so nothing counts as repriced (it used to count every sellable listing).
    expect(full.repriced).toBe(0);
    expect((full.unchanged ?? 0) + (full.held ?? 0) + full.unpublished).toBe(30);
  });

  it("sync stops inside a batch once its deadline passes, leaving the rest for the next run", async () => {
    const a = pagedAdapter(30);
    await importFromSupplier(db, a, { pageSize: 50 });
    const deadline = Date.now() + 60_000;
    let calls = 0;
    const realNow = Date.now.bind(Date);
    const slow = { ...a, code: a.code, getProduct: async (id: string) => { if (++calls === 5) vi.spyOn(Date, "now").mockImplementation(() => realNow() + 120_000); return a.getProduct(id); } } as typeof a;
    try {
      const r = await syncSupplierInventory(db, slow, undefined, { batchSize: 200, deadline });
      expect(r.checked).toBe(5);
      expect(r.errors.some((e) => e.includes("time budget reached"))).toBe(true);
    } finally { vi.restoreAllMocks(); }
  });
});

describe("rate budgeting", () => {
  it("grants up to the per-minute budget across callers and then refuses", async () => {
    const grants = await Promise.all(Array.from({ length: 10 }, () => takeBudget(db, "cj", 1, 6, T0.getTime())));
    expect(grants.filter((g) => g.granted)).toHaveLength(6);
    expect((await takeBudget(db, "cj", 1, 6, T0.getTime() + 61_000)).granted).toBe(true); // next window
    expect((await takeBudget(db, "other", 1, 6, T0.getTime())).granted).toBe(true); // separate supplier budget
  });

  it("wrapped adapters wait for the next window, then fail retryably when the wait is too long", async () => {
    let clock = T0.getTime();
    const slept: number[] = [];
    const a = withRateBudget(db, pagedAdapter(3), { perMinute: 2, maxWaitMs: 70_000, now: () => clock, sleep: async (ms) => { slept.push(ms); clock += ms; } });
    await a.searchProducts({ page: 1, pageSize: 5 });
    await a.getProduct("P0");
    await a.getProduct("P1"); // third call: budget spent, sleeps into the next window
    expect(slept).toHaveLength(1);
    expect(slept[0]).toBeGreaterThan(0);
    clock += 120_000; // a fresh window
    const tight = withRateBudget(db, pagedAdapter(3), { perMinute: 1, maxWaitMs: 1000, now: () => clock, sleep: async (ms) => { clock += ms; } });
    await tight.getProduct("P0");
    await expect(tight.getProduct("P0")).rejects.toMatchObject({ retryable: true, message: expect.stringContaining("rate budget") });
  });

  it("per-supplier defaults and overrides", () => {
    expect(supplierRatePerMinute("cj", { CJ_REQUESTS_PER_SECOND: "2" })).toBe(120);
    expect(supplierRatePerMinute("cj", {})).toBe(60);
    expect(supplierRatePerMinute("x-y", { RATE_X_Y_PER_MIN: "30" })).toBe(30);
  });
});

describe("stuck order detector and watchdog", () => {
  async function seedOrder(status: "PAID" | "SHIPPED", createdAt: Date, number = "SM-S1") {
    const product = await db.product.create({ data: { slug: `p-${number}`, title: "P", dedupeKey: `k-${number}`, published: true } });
    const variant = await db.variant.create({ data: { productId: product.id, sku: `S-${number}`, optionLabel: "X", priceCents: 1000 } });
    return db.order.create({ data: { number, email: "a@b.co", status, createdAt, subtotalCents: 1000, totalCents: 1000, shippingAddress: {}, items: { create: [{ variantId: variant.id, productId: product.id, quantity: 1, unitPriceCents: 1000 }] } } });
  }

  it("flags paid orders with no supplier order, once, and clears the alert when resolved", async () => {
    const old = await seedOrder("PAID", new Date(Date.now() - 2 * 3600_000));
    await seedOrder("PAID", new Date(), "SM-S2"); // fresh: not stuck
    const r1 = await detectStuckOrders(db);
    expect(r1.paidNoSupplierOrder).toEqual([old.id]);
    await detectStuckOrders(db);
    const alerts = await db.automationAlert.findMany({ where: { kind: "order.stuck" } });
    expect(alerts).toHaveLength(1);
    expect(alerts[0].occurrences).toBe(2);
    await db.order.update({ where: { id: old.id }, data: { status: "SHIPPED" } });
    await detectStuckOrders(db);
    expect(await db.automationAlert.count({ where: { kind: "order.stuck", resolvedAt: null } })).toBe(0);
  });

  it("flags supplier orders left PENDING and failed-after-retries", async () => {
    const o = await seedOrder("PAID", new Date(Date.now() - 3600_000));
    const sup = await db.supplier.create({ data: { code: "mock", name: "Mock", enabled: true } });
    const so = await db.supplierOrder.create({ data: { orderId: o.id, supplierId: sup.id, idempotencyKey: `${o.number}:mock`, status: "PENDING" } });
    await db.$executeRaw`UPDATE "SupplierOrder" SET "updatedAt" = now() - interval '1 hour' WHERE id = ${so.id}`;
    const r = await detectStuckOrders(db);
    expect(r.pendingSupplierOrders).toEqual([so.id]);
    expect(r.paidNoSupplierOrder).toEqual([]);
    await db.supplierOrder.update({ where: { id: so.id }, data: { status: "FAILED", flaggedAt: new Date(), lastError: "bad address" } });
    const r2 = await detectStuckOrders(db);
    expect(r2.flagged).toEqual([so.id]);
    expect((await db.automationAlert.findMany({ where: { kind: "supplier-order.stuck", resolvedAt: null } })).map((a) => a.message).join()).toContain("bad address");
  });

  it("the watchdog recovers a dead job's lease and reports it", async () => {
    await acquireLease(db, "tracking", "dead", { now: new Date(Date.now() - 3600_000) });
    const out = await runWatchdog();
    expect(out.result.recoveredLeases).toEqual(["tracking"]);
  });
});
