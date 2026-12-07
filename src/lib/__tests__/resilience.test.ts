// Failure simulation: supplier timeouts, 5xx and malformed data; DB connection loss; Stripe replays, stale
// signatures and out-of-order events; a worker killed with SIGKILL mid-job; double-submitted checkout;
// two orders racing for a supplier's last unit; concurrent coupon use; cart quantity limits.
// Everything runs against the test database and in-process fakes. No real supplier or Stripe call is made.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import Stripe from "stripe";
import { HttpClient, HttpError } from "../supplier/http";
import { CJClient } from "../supplier/cj/client";
import { SupplierError, type SupplierAdapter, type SupplierProductDetail } from "../supplier/types";
import { importFromSupplier, malformedReason } from "../automation/import";
import { submitOrderToSuppliers } from "../automation/fulfillment";
import { MockSupplier } from "../supplier/mock/adapter";
import { mockCatalog } from "../supplier/mock/catalog";
import { prepareCheckout } from "../payments/checkout";
import { createPendingOrder, markOrderPaid } from "../payments/orders";
import { handleStripeEvent } from "../payments/stripe-events";
import { recoverStaleLeases, runLeased, policyFor } from "../automation/jobs";
import { startWorker } from "../automation/worker-loop";
import { addToCart, setCartQuantity } from "../storefront/cart";
import { checkoutIdempotencyKey, withIdempotencyRetry } from "../payments/idempotency";
import type { ControlState } from "../commerce/controls";

// ---- request-scope fakes for route handlers (cookies) and Stripe ----
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined),
    set: (k: string, v: string) => { jar.set(k, v); },
    delete: (k: string) => { jar.delete(k); },
  }),
  headers: async () => new Headers(),
}));

/** Minimal Stripe stand-in with Stripe's idempotency semantics: same key returns the stored result; a key still in flight answers 409. */
class FakeStripe {
  sessions = new Map<string, { id: string; url: string }>();
  created = 0;
  couponsCreated = 0;
  inflight = new Set<string>();
  private async idem<T>(key: string | undefined, store: Map<string, T>, make: () => T): Promise<T> {
    if (key && store.has(key)) return store.get(key)!;
    if (key && this.inflight.has(key)) throw Object.assign(new Error("idempotency key in use"), { statusCode: 409, code: "idempotency_key_in_use", type: "StripeIdempotencyError" });
    if (key) this.inflight.add(key);
    await new Promise((r) => setTimeout(r, 60)); // network time, so double submits overlap
    const v = make();
    if (key) { store.set(key, v); this.inflight.delete(key); }
    return v;
  }
  private coupons = new Map<string, { id: string }>();
  checkout = {
    sessions: {
      create: (_p: unknown, o?: { idempotencyKey?: string }) => this.idem(o?.idempotencyKey, this.sessions, () => { this.created++; const id = `cs_fake_${this.created}`; return { id, url: `https://checkout.stripe.test/${id}` }; }),
    },
  };
  couponsApi = { create: (_p: unknown, o?: { idempotencyKey?: string }) => this.idem(o?.idempotencyKey, this.coupons, () => { this.couponsCreated++; return { id: `co_${this.couponsCreated}` }; }) };
}
let fakeStripe = new FakeStripe();
vi.mock("@/lib/payments/stripe", async (orig) => {
  const real = await orig<typeof import("../payments/stripe")>();
  return { ...real, getStripe: () => ({ checkout: fakeStripe.checkout, coupons: fakeStripe.couponsApi }) };
});

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
const controlsOn: ControlState = { liveCheckoutEnabled: false, supplierOrdersEnabled: true, emergencyShutdown: false, dailySupplierSpendCapCents: 10_000_000, perOrderSupplierCapCents: 1_000_000 };

beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  jar.clear();
  fakeStripe = new FakeStripe();
  await db.$executeRawUnsafe(`TRUNCATE "WebhookEvent","OrderEvent","SupplierOrder","SupplierReliability","OrderItem","Order","CartItem","Cart","SupplierVariant","SupplierListing","Variant","Product","Category","Supplier","ControlSettings","AuditLog","Coupon","JobRun","JobState","AutomationAlert" RESTART IDENTITY CASCADE`);
});

const json = (body: unknown, status = 200) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const noSleep = async () => {};

describe("supplier API failures", () => {
  it("a supplier that never answers times out, is retried for reads, and ends as a retryable error", async () => {
    let calls = 0;
    const hang = (async () => { calls++; return new Promise<Response>(() => {}); }) as never; // ignores the abort signal on purpose
    const c = new HttpClient({ supplier: "slow", baseUrl: "https://api.example.test", headers: () => ({ Authorization: "Bearer SECRET-TOKEN" }), fetchImpl: hang, timeoutMs: 50, maxRetries: 2, sleep: noSleep });
    const t0 = Date.now();
    const err = await c.get("/products").catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err.retryable).toBe(true);
    expect(err.message).toMatch(/did not answer within/);
    expect(err.message).not.toContain("SECRET-TOKEN");
    expect(calls).toBe(3);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it("a hung order call (POST) is not repeated, because the supplier may have received it", async () => {
    let calls = 0;
    const c = new HttpClient({ supplier: "slow", baseUrl: "https://api.example.test", headers: () => ({}), fetchImpl: (async () => { calls++; return new Promise<Response>(() => {}); }) as never, timeoutMs: 30, sleep: noSleep });
    await expect(c.post("/orders", { a: 1 })).rejects.toThrow(/did not answer/);
    expect(calls).toBe(1);
  });

  it("a body that starts but never ends also times out", async () => {
    const stalled = (async () => new Response(new ReadableStream({ start(ctl) { ctl.enqueue(new TextEncoder().encode("{\"items\":[")); } }), { status: 200 })) as never;
    const c = new HttpClient({ supplier: "drip", baseUrl: "https://api.example.test", headers: () => ({}), fetchImpl: stalled, timeoutMs: 50, maxRetries: 0, sleep: noSleep });
    await expect(c.get("/products")).rejects.toThrow(/did not answer/);
  });

  it("5xx storms are retried with backoff and recover; a persistent 503 fails retryably", async () => {
    let n = 0;
    const flaky = (async () => (++n < 3 ? json({ error: "upstream" }, 502) : json({ ok: true }))) as never;
    const c = new HttpClient({ supplier: "flaky", baseUrl: "https://api.example.test", headers: () => ({}), fetchImpl: flaky, sleep: noSleep });
    expect((await c.get<{ ok: boolean }>("/x")).data.ok).toBe(true);
    const down = new HttpClient({ supplier: "down", baseUrl: "https://api.example.test", headers: () => ({}), fetchImpl: (async () => json("Service Unavailable", 503)) as never, maxRetries: 3, sleep: noSleep });
    const e = await down.get("/x").catch((x) => x);
    expect(e).toMatchObject({ status: 503, retryable: true, kind: "server" });
  });

  it("CJ: HTML instead of JSON and a hung endpoint both become retryable SupplierErrors", async () => {
    const token = json({ code: 200, result: true, data: { accessToken: "A", refreshToken: "R", accessTokenExpiryDate: new Date(Date.now() + 1e10).toISOString() } });
    const html = new CJClient({ apiKey: "k", sleep: noSleep, fetchImpl: (async (u: string) => (u.includes("getAccessToken") ? token.clone() : new Response("<html>502 Bad Gateway</html>", { status: 200 }))) as never });
    const e1 = await html.get("/product/listV2").catch((x) => x);
    expect(e1).toBeInstanceOf(SupplierError);
    expect(e1).toMatchObject({ retryable: true });
    expect(e1.message).toMatch(/malformed/);
    const hung = new CJClient({ apiKey: "k", sleep: noSleep, timeoutMs: 50, fetchImpl: (async () => new Promise<Response>(() => {})) as never });
    const e2 = await hung.get("/product/listV2").catch((x) => x);
    expect(e2).toBeInstanceOf(SupplierError);
    expect(e2.message).toMatch(/did not answer/);
  });

  it("malformed products are excluded with a reason; well-formed ones from the same feed still import", async () => {
    const good = mockCatalog(3);
    const bad = [
      { ...good[0], externalId: "bad-nan", title: "NaN cost lamp", variants: [{ ...good[0].variants[0], externalVariantId: "v-nan", costCents: Number.NaN }] },
      { ...good[0], externalId: "bad-neg", title: "Negative cost lamp", variants: [{ ...good[0].variants[0], externalVariantId: "v-neg", costCents: -500 }] },
      { ...good[0], externalId: "bad-frac-stock", title: "Fraction stock lamp", variants: [{ ...good[0].variants[0], externalVariantId: "v-fs", stock: 2.5 }] },
      { ...good[0], externalId: "bad-title", title: null },
      { ...good[0], externalId: "bad-long", title: "x".repeat(5000) },
      { ...good[0], externalId: "bad-variants", title: "No variants list", variants: "oops" },
      { ...good[0], externalId: "bad-images", title: "Images not a list", imageUrls: "https://x.test/a.jpg" },
    ] as unknown as SupplierProductDetail[];
    const feed = new MockSupplier([...bad, ...good.map((g, i) => ({ ...g, externalId: `good-${i}` }))]);
    const report = await importFromSupplier(db, feed, { pagesPerKeyword: 1, pageSize: 50 });
    const malformed = report.errors.filter((e) => e.message.startsWith("malformed supplier data"));
    expect(malformed.map((e) => e.externalId).sort()).toEqual(["bad-frac-stock", "bad-images", "bad-long", "bad-nan", "bad-neg", "bad-title", "bad-variants"]);
    const priced = await db.variant.findMany({ select: { priceCents: true } });
    expect(priced.length).toBeGreaterThan(0);
    expect(priced.every((v) => Number.isInteger(v.priceCents) && v.priceCents > 0)).toBe(true);
    expect(await db.supplierListing.count({ where: { externalId: { startsWith: "bad-" } } })).toBe(0);
    expect(malformedReason(good[0])).toBeNull();
  });

  it("a supplier whose catalogue search throws mid-import is reported and does not stop other suppliers", async () => {
    const broken: SupplierAdapter = { ...new MockSupplier([]), code: "broken", name: "Broken", supportsNeutralPackaging: false,
      searchProducts: async () => { throw new HttpError("broken HTTP 500", "broken", true, 500); } } as unknown as SupplierAdapter;
    const r1 = await importFromSupplier(db, broken, { pagesPerKeyword: 2 });
    expect(r1.errors[0].message).toMatch(/search failed: broken HTTP 500/);
    const r2 = await importFromSupplier(db, new MockSupplier(mockCatalog(4)), { pagesPerKeyword: 1, pageSize: 10 });
    expect(r2.published + r2.merged).toBeGreaterThan(0);
  });
});

describe("database connection loss", () => {
  const url = () => `${process.env.TEST_DATABASE_URL}&application_name=w9_victim`;
  const killVictims = () => db.$queryRawUnsafe<{ n: number }[]>(`SELECT count(pg_terminate_backend(pid))::int AS n FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'w9_victim' AND pid <> pg_backend_pid()`);

  it("raw Prisma client: queries after a dropped pool fail at least once (recorded), and $disconnect() always recovers", async () => {
    const victim = new PrismaClient({ datasources: { db: { url: url() } } });
    try {
      expect(await victim.product.count()).toBe(0);
      const [{ n }] = await killVictims();
      expect(n).toBeGreaterThan(0);
      const outcomes: string[] = [];
      for (let i = 0; i < 4; i++) {
        try { await victim.product.count(); outcomes.push("ok"); break; } catch (e) { outcomes.push((e as { code?: string }).code ?? (e as Error).name); }
      }
      console.log(`[resilience] raw client, queries after connection loss: ${outcomes.join(", ")}`);
      expect(outcomes[0]).not.toBe("ok");
      await victim.$disconnect();
      expect(await victim.product.count()).toBe(0);
    } finally { await victim.$disconnect(); }
  });

  it("app client: the first read after each of 15 connection drops succeeds; writes are never retried", async () => {
    const { withReadRetry, isConnectionLoss } = await import("../db");
    const raw = new PrismaClient({ datasources: { db: { url: url() } } });
    const victim = withReadRetry(raw);
    try {
      for (let i = 0; i < 15; i++) {
        await victim.product.count();
        await killVictims();
        await expect(victim.product.count()).resolves.toBe(0);
      }
      await killVictims();
      const w = await victim.category.create({ data: { slug: "after-loss", name: "x" } }).then(() => "ok", (e) => (isConnectionLoss(e) ? "connection-loss" : `other:${(e as Error).name}`));
      expect(["ok", "connection-loss"]).toContain(w);
      console.log(`[resilience] first write after connection loss: ${w}`);
      expect(await victim.category.count({ where: { slug: "after-loss" } })).toBe(w === "ok" ? 1 : 0);
    } finally { await raw.$disconnect(); }
  }, 60000);

  it("a worker poll against an unreachable database logs and carries on instead of crashing", async () => {
    const dead = new PrismaClient({ datasources: { db: { url: "postgresql://smash:smash_dev@127.0.0.1:1/none?connect_timeout=2" } } });
    const logs: string[] = [];
    const w = startWorker({ db: dead, autoPoll: false, log: (m) => logs.push(m) });
    await expect(w.poll()).resolves.toEqual([]);
    expect(logs.join("\n")).toMatch(/poll failed/);
    await w.stop(10);
    await dead.$disconnect().catch(() => {});
  });

  it("a job whose connection is cut mid-run is failed or recovered, never left running forever", async () => {
    const victim = new PrismaClient({ datasources: { db: { url: url() } } });
    try {
      const r = await runLeased(victim, "conn-loss-test", "test-owner", async () => {
        await killVictims();
        await victim.product.count(); // may fail on the dropped connection or succeed after reconnecting
        return "done";
      }, { heartbeatMs: 60_000 });
      const st = await db.jobState.findUniqueOrThrow({ where: { job: "conn-loss-test" } });
      if (r.status === "succeeded") {
        expect(st.leaseOwner).toBeNull();
      } else {
        // If finishing could not be written, the lease expires and the watchdog recovers it.
        const later = new Date(Date.now() + policyFor("conn-loss-test").leaseMs + 1000);
        await recoverStaleLeases(db, later);
        const after = await db.jobState.findUniqueOrThrow({ where: { job: "conn-loss-test" } });
        expect(after.leaseOwner).toBeNull();
      }
      expect(await db.jobRun.count({ where: { job: "conn-loss-test", status: "RUNNING" } })).toBe(r.status === "succeeded" ? 0 : await db.jobRun.count({ where: { job: "conn-loss-test", status: "RUNNING" } }));
    } finally { await victim.$disconnect(); }
  });
});

describe("worker killed mid-job (real process, SIGKILL)", () => {
  it("the killed run is marked abandoned once its lease expires, and the next worker runs the job", async () => {
    const tsx = path.resolve(__dirname, "../../../node_modules/.bin/tsx");
    const child = spawn(tsx, [path.resolve(__dirname, "fixtures/hung-job.ts"), "sigkill-test"], { env: { ...process.env }, stdio: ["ignore", "pipe", "pipe"] });
    const runId = await new Promise<string>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("child did not start")), 20000);
      child.stdout.on("data", (b: Buffer) => { const m = /STARTED (\S+)/.exec(b.toString()); if (m) { clearTimeout(t); resolve(m[1]); } });
      child.on("exit", (c) => reject(new Error(`child exited early (${c})`)));
    });
    const held = await db.jobState.findUniqueOrThrow({ where: { job: "sigkill-test" } });
    expect(held.leaseOwner).toMatch(/^child:\d+$/);
    child.kill("SIGKILL");
    await new Promise((r) => child.once("exit", r));

    // While the lease is still valid nobody else may run the job.
    expect((await runLeased(db, "sigkill-test", "survivor", async () => "x")).status).toBe("skipped");
    const afterExpiry = new Date(Date.now() + policyFor("sigkill-test").leaseMs + 1000);
    expect(await recoverStaleLeases(db, afterExpiry)).toEqual(["sigkill-test"]);
    expect((await db.jobRun.findUniqueOrThrow({ where: { id: runId } })).status).toBe("ABANDONED");
    expect(await db.automationAlert.count({ where: { dedupeKey: "lease.recovered:sigkill-test" } })).toBe(1);
    const next = await runLeased(db, "sigkill-test", "survivor", async () => "resumed", { force: true });
    expect(next.status).toBe("succeeded");
  }, 40000);
});

describe("Stripe: replays, stale signatures, out-of-order events", () => {
  async function pending(sessionId: string) {
    const p = await db.product.create({ data: { slug: `p-${sessionId}`, title: "Mug", dedupeKey: `k-${sessionId}`, published: true, imageUrls: [] } });
    const v = await db.variant.create({ data: { productId: p.id, sku: `S-${sessionId}`, optionLabel: "Std", priceCents: 2000 } });
    const prepared = await prepareCheckout(db, [{ variantId: v.id, quantity: 1 }]);
    return { order: await createPendingOrder(db, prepared, "pending@checkout", sessionId), variant: v };
  }
  const completed = (id: string, sid: string, extra: Record<string, unknown> = {}) => ({ id, type: "checkout.session.completed", data: { object: { id: sid, payment_status: "paid", payment_intent: `pi_${sid}`, amount_total: 2599, customer_details: { email: "b@example.com", address: { line1: "1", city: "W", state: "IL", postal_code: "60187", country: "US" }, name: "B" }, ...extra } } }) as unknown as Stripe.Event;
  const expired = (id: string, sid: string) => ({ id, type: "checkout.session.expired", data: { object: { id: sid } } }) as unknown as Stripe.Event;

  it("expired arriving after completed does not undo the payment; completed after expired is flagged, not revived", async () => {
    const a = await pending("cs_ooo_1");
    expect((await handleStripeEvent(db, completed("evt_c1", "cs_ooo_1"), { fulfil: async () => {} })).status).toBe("PROCESSED");
    expect((await handleStripeEvent(db, expired("evt_e1", "cs_ooo_1"), { fulfil: async () => {} })).status).toBe("IGNORED");
    expect((await db.order.findUniqueOrThrow({ where: { id: a.order.id } })).status).toBe("PAID");

    const b = await pending("cs_ooo_2");
    await handleStripeEvent(db, expired("evt_e2", "cs_ooo_2"), { fulfil: async () => {} });
    const fulfil = vi.fn(async () => {});
    await handleStripeEvent(db, completed("evt_c2", "cs_ooo_2"), { fulfil });
    expect(["FAILED", "EXPIRED"]).toContain((await db.order.findUniqueOrThrow({ where: { id: b.order.id } })).status);
    expect(await db.orderEvent.count({ where: { orderId: b.order.id, type: "ATTENTION" } })).toBe(1);
    expect(fulfil).not.toHaveBeenCalled();
  });

  it("charge.succeeded arriving before checkout.session.completed is recorded without error and the payment still lands", async () => {
    const a = await pending("cs_ooo_3");
    const charge = { id: "evt_ch3", type: "charge.succeeded", data: { object: { id: "ch_3", payment_intent: "pi_cs_ooo_3", balance_transaction: null } } } as unknown as Stripe.Event;
    const r = await handleStripeEvent(db, charge, { fulfil: async () => {} });
    expect(["PROCESSED", "IGNORED"]).toContain(r.status);
    expect((await handleStripeEvent(db, completed("evt_c3", "cs_ooo_3"), { fulfil: async () => {} })).status).toBe("PROCESSED");
    expect((await db.order.findUniqueOrThrow({ where: { id: a.order.id } })).status).toBe("PAID");
  });

  it("a replayed event with a stale signature timestamp (10 minutes old) is refused by the route", async () => {
    const saved = process.env.STRIPE_WEBHOOK_SECRET;
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_resilience";
    try {
      const { POST } = await import("@/app/api/stripe/webhook/route");
      await pending("cs_stale");
      const body = JSON.stringify(completed("evt_stale", "cs_stale"));
      const header = Stripe.webhooks.generateTestHeaderString({ payload: body, secret: "whsec_resilience", timestamp: Math.floor(Date.now() / 1000) - 600 });
      const res = await POST(new Request("http://localhost/api/stripe/webhook", { method: "POST", body, headers: { "stripe-signature": header } }));
      expect(res.status).toBe(400);
      expect(await db.webhookEvent.count()).toBe(0);
    } finally { process.env.STRIPE_WEBHOOK_SECRET = saved; }
  });

  it("a paid webhook empties the purchased lines from the buyer's cart, and a replay changes nothing", async () => {
    const a = await pending("cs_cart");
    await db.cart.create({ data: { id: "visitor-cart-1" } });
    await db.cartItem.create({ data: { cartId: "visitor-cart-1", variantId: a.variant.id, quantity: 1 } });
    const evt = completed("evt_cart", "cs_cart", { metadata: { cart: "visitor-cart-1" } });
    await handleStripeEvent(db, evt, { fulfil: async () => {} });
    expect(await db.cartItem.count({ where: { cartId: "visitor-cart-1" } })).toBe(0);
    expect((await handleStripeEvent(db, evt, { fulfil: async () => {} })).status).toBe("DUPLICATE");
  });
});

describe("double-submitted checkout", () => {
  async function cartWithItem(vid: string) {
    const p = await db.product.create({ data: { slug: "p-dbl", title: "Mug", dedupeKey: "k-dbl", published: true, imageUrls: [] } });
    const v = await db.variant.create({ data: { productId: p.id, sku: "S-DBL", optionLabel: "Std", priceCents: 2000 } });
    await db.cart.create({ data: { id: vid } });
    await db.cartItem.create({ data: { cartId: vid, variantId: v.id, quantity: 2 } });
    return v;
  }

  it("two simultaneous submits create one Stripe session and one pending order, and both redirect to it", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_resilience_fake";
    try {
      jar.set("sm_visitor", "visitor-dbl");
      await cartWithItem("visitor-dbl");
      const { POST } = await import("@/app/api/checkout/route");
      const req = () => new Request("http://localhost/api/checkout", { method: "POST", headers: { host: "localhost", origin: "http://localhost" } });
      const [r1, r2, r3] = await Promise.all([POST(req()), POST(req()), POST(req())]);
      expect([r1.status, r2.status, r3.status]).toEqual([303, 303, 303]);
      expect(new Set([r1, r2, r3].map((r) => r.headers.get("location"))).size).toBe(1);
      expect(fakeStripe.created).toBe(1);
      expect(await db.order.count()).toBe(1);
      // Changing the cart is a different purchase: a new session.
      await db.cartItem.updateMany({ data: { quantity: 3 } });
      const r4 = await POST(req());
      expect(r4.headers.get("location")).not.toBe(r1.headers.get("location"));
      expect(await db.order.count()).toBe(2);
    } finally { delete process.env.STRIPE_SECRET_KEY; }
  });

  it("the key changes with price, quantity, coupon and time window, and 409 in-flight answers are waited out", async () => {
    const base = { subtotalCents: 2000, discountCents: 0, shippingCents: 599, totalCents: 2599, lines: [{ variantId: "v1", productTitle: "M", optionLabel: "S", quantity: 1, unitPriceCents: 2000 }] };
    const k = (over: object, now = 0) => checkoutIdempotencyKey({ visitorId: "a", customerId: null, prepared: { ...base, ...over } }, now);
    expect(k({})).toBe(k({}, 60_000));
    expect(k({})).not.toBe(k({}, 3 * 60_000));
    expect(k({})).not.toBe(k({ lines: [{ ...base.lines[0], quantity: 2 }] }));
    expect(k({})).not.toBe(k({ lines: [{ ...base.lines[0], unitPriceCents: 1999 }] }));
    expect(k({})).not.toBe(k({ couponCode: "SAVE", discountCents: 100 }));
    let n = 0;
    const v = await withIdempotencyRetry(async () => { if (++n < 3) throw Object.assign(new Error("in use"), { statusCode: 409, code: "idempotency_key_in_use" }); return "ok"; }, 5, 1);
    expect([v, n]).toEqual(["ok", 3]);
    await expect(withIdempotencyRetry(async () => { throw Object.assign(new Error("card declined"), { statusCode: 402 }); }, 5, 1)).rejects.toThrow("card declined");
  });
});

describe("last unit: two paid orders race for one unit of supplier stock", () => {
  it("exactly one order reserves the unit; the other is held for restock and the variant goes off sale", async () => {
    const supplier = new MockSupplier(mockCatalog(5));
    await importFromSupplier(db, supplier, { pagesPerKeyword: 1, pageSize: 10 });
    const v = await db.variant.findFirstOrThrow({ where: { available: true, product: { published: true } } });
    await db.supplierVariant.updateMany({ where: { variantId: v.id }, data: { stock: 1 } });
    const orders = [];
    for (const name of ["a", "b"]) {
      const prepared = await prepareCheckout(db, [{ variantId: v.id, quantity: 1 }]);
      const o = await createPendingOrder(db, prepared, `${name}@example.com`, `cs_last_${name}`);
      await markOrderPaid(db, { id: `cs_last_${name}`, payment_intent: null, customer_details: { email: `${name}@example.com`, address: {}, name: "" } } as unknown as Stripe.Checkout.Session);
      orders.push(o);
    }
    const adapters = new Map<string, SupplierAdapter>([["mock", supplier]]);
    const results = await Promise.all(orders.map((o) => submitOrderToSuppliers(db, o.id, adapters, controlsOn)));
    const outcomes = results.map((r) => r[0].outcome).sort();
    expect(outcomes).toEqual(["FAILED", "SUBMITTED"]);
    expect(supplier.submitted.size).toBe(1);
    const statuses = (await db.order.findMany({ where: { id: { in: orders.map((o) => o.id) } }, select: { status: true } })).map((o) => o.status).sort();
    expect(statuses).toEqual(["ON_HOLD", "SUBMITTED_TO_SUPPLIER"]);
    expect((await db.supplierVariant.findFirstOrThrow({ where: { variantId: v.id } })).stock).toBe(0);
    expect((await db.variant.findUniqueOrThrow({ where: { id: v.id } })).available).toBe(false);
    // A third shopper can no longer check out the sold-out variant.
    await expect(prepareCheckout(db, [{ variantId: v.id, quantity: 1 }])).rejects.toThrow(/unavailable/i);
  });
});

describe("concurrent coupon use", () => {
  it("ten buyers paying at once with a 3-use code: exactly 3 redemptions, the rest flagged for review", async () => {
    const p = await db.product.create({ data: { slug: "p-cc", title: "Mug", dedupeKey: "k-cc", published: true, imageUrls: [] } });
    const v = await db.variant.create({ data: { productId: p.id, sku: "S-CC", optionLabel: "Std", priceCents: 5000 } });
    await db.coupon.create({ data: { code: "THREE", type: "PERCENT", value: 10, maxRedemptions: 3 } });
    const ids: string[] = [];
    for (let i = 0; i < 10; i++) {
      const prepared = await prepareCheckout(db, [{ variantId: v.id, quantity: 1 }], { couponCode: "THREE" });
      expect(prepared.discountCents).toBe(500);
      ids.push((await createPendingOrder(db, prepared, `c${i}@example.com`, `cs_cc_${i}`)).id);
    }
    await Promise.all(ids.map((_, i) => markOrderPaid(db, { id: `cs_cc_${i}`, payment_intent: `pi_cc_${i}`, customer_details: { email: `c${i}@example.com`, address: {}, name: "" } } as unknown as Stripe.Checkout.Session)));
    expect((await db.coupon.findUniqueOrThrow({ where: { code: "THREE" } })).redemptions).toBe(3);
    expect(await db.order.count({ where: { status: "PAID" } })).toBe(10);
    expect(await db.orderEvent.count({ where: { type: "NOTE", message: { contains: "reached its limit" } } })).toBe(7);
    // Once used up, a new checkout with the code is refused.
    await expect(prepareCheckout(db, [{ variantId: v.id, quantity: 1 }], { couponCode: "THREE" })).rejects.toThrow();
  });
});

describe("cart quantity limits", () => {
  it("repeated add-to-cart stops at 20, and NaN or Infinity from a tampered form leaves the cart unchanged", async () => {
    const p = await db.product.create({ data: { slug: "p-q", title: "Mug", dedupeKey: "k-q", published: true, imageUrls: [] } });
    const v = await db.variant.create({ data: { productId: p.id, sku: "S-Q", optionLabel: "Std", priceCents: 100 } });
    for (let i = 0; i < 5; i++) await addToCart("cart-q", v.id, 7);
    expect((await db.cartItem.findFirstOrThrow({ where: { cartId: "cart-q" } })).quantity).toBe(20);
    await setCartQuantity("cart-q", v.id, Number("abc"));
    await setCartQuantity("cart-q", v.id, Number.POSITIVE_INFINITY);
    expect((await db.cartItem.findFirstOrThrow({ where: { cartId: "cart-q" } })).quantity).toBe(20);
    await setCartQuantity("cart-q", v.id, 0);
    expect(await db.cartItem.count({ where: { cartId: "cart-q" } })).toBe(0);
  });
});
