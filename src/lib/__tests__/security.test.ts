import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { decryptJson, encryptJson, maskedPreview } from "../security/secrets";
import { safeEqual } from "../security/compare";
import { clientIp, isSameOrigin } from "../security/request";
import { THROTTLE_RULES, clearFailures, countFailure, lockedUntil } from "../security/throttle";
import { cronAuthorised } from "../security/cron";
import { signIn, signUp, THROTTLED, BAD_CREDENTIALS } from "../accounts/service";
import { issueAdminSession, isValidAdminToken, revokeAdminToken, checkPassword } from "../admin/auth";
import { getStripe } from "../payments/stripe";
import { refundAmountProblem, releaseRefund, reserveRefund } from "../payments/refunds";
import { markOrderPaid } from "../payments/orders";
import { applyCoupon } from "../promotions/coupons";
import { lookupOrder } from "../track/lookup";
import { displayPreview } from "../supplier/connections";
import { headersForHop } from "../supplier/feed/safe-fetch";
import { POST as checkoutPost } from "../../app/api/checkout/route";
import { POST as cronPost } from "../../app/api/cron/route";

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "AuthThrottle","AdminSession","CustomerSession","Customer","OrderEvent","OrderItem","Order","Refund" RESTART IDENTITY CASCADE`);
});

describe("credential encryption", () => {
  it("uses a fresh IV for every encryption", () => {
    const a = encryptJson({ k: "same" }), b = encryptJson({ k: "same" });
    expect(a).not.toBe(b);
    expect(a.split(".")[1]).not.toBe(b.split(".")[1]);
  });
  it("refuses truncated tags, wrong IV lengths and extra segments", () => {
    const [v, iv, tag, data] = encryptJson({ k: "x" }).split(".");
    const short = Buffer.from(tag, "base64").subarray(0, 4).toString("base64");
    expect(() => decryptJson([v, iv, short, data].join("."))).toThrow("unrecognised");
    expect(() => decryptJson([v, Buffer.alloc(8).toString("base64"), tag, data].join("."))).toThrow("unrecognised");
    expect(() => decryptJson([v, iv, tag, data, "x"].join("."))).toThrow("unrecognised");
  });
  it("refuses a malformed or wrong-length key", () => {
    const saved = process.env.SECRETS_KEY;
    try {
      process.env.SECRETS_KEY = "not base64 !!";
      expect(() => encryptJson({ k: "x" })).toThrow("SECRETS_KEY");
      process.env.SECRETS_KEY = Buffer.alloc(16, 1).toString("base64");
      expect(() => encryptJson({ k: "x" })).toThrow("32 bytes");
    } finally { process.env.SECRETS_KEY = saved; }
  });
  it("masks short secrets completely and never echoes the key in errors", () => {
    expect(maskedPreview({ a: "abcdefgh" }).a).toBe("••••••");
    expect(maskedPreview({ a: "sk-live-abcdef123456" }).a).toBe("••••3456");
    const saved = process.env.SECRETS_KEY;
    process.env.SECRETS_KEY = "AAAA";
    try { encryptJson({ k: "x" }); } catch (e) { expect((e as Error).message).not.toContain("AAAA"); }
    process.env.SECRETS_KEY = saved;
  });
  it("hides a feed URL's query string from the browser view", () => {
    expect(displayPreview("https://feeds.example.com/a.csv?token=SECRET123")).toBe("https://feeds.example.com/a.csv?••••");
    expect(displayPreview("https://feeds.example.com/a.csv")).toBe("https://feeds.example.com/a.csv");
  });
});

describe("constant-time comparison and request helpers", () => {
  it("safeEqual compares equal, different and different-length strings", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
  it("cron needs a long secret and the exact bearer token", () => {
    const secret = "s".repeat(40);
    expect(cronAuthorised(`Bearer ${secret}`, secret)).toBe(true);
    expect(cronAuthorised(`Bearer ${secret}x`, secret)).toBe(false);
    expect(cronAuthorised(null, secret)).toBe(false);
    expect(cronAuthorised("Bearer short", "short")).toBe(false);
    expect(cronAuthorised("Bearer x", undefined)).toBe(false);
  });
  it("cron route answers 401 without the secret and leaks nothing", async () => {
    process.env.CRON_SECRET = "c".repeat(40);
    const r = await cronPost(new Request("http://localhost/api/cron", { method: "POST", headers: { authorization: "Bearer wrong" } }));
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({ error: "unauthorised" });
  });
  it("rejects cross-origin posts and trusts only edge IP headers", async () => {
    const mk = (h: Record<string, string>) => new Request("http://localhost/api/checkout", { method: "POST", headers: h });
    expect(isSameOrigin(mk({ origin: "https://evil.example", host: "shop.example" }))).toBe(false);
    expect(isSameOrigin(mk({ origin: "https://shop.example", host: "shop.example" }))).toBe(true);
    expect(isSameOrigin(mk({}))).toBe(true);
    expect((await checkoutPost(mk({ origin: "https://evil.example", host: "shop.example" }))).status).toBe(403);
    expect(clientIp(new Headers({ "x-forwarded-for": "6.6.6.6, 1.2.3.4" }))).toBe("1.2.3.4");
    expect(clientIp(new Headers({ "x-nf-client-connection-ip": "9.9.9.9", "x-forwarded-for": "6.6.6.6" }))).toBe("9.9.9.9");
    expect(clientIp(new Headers())).toBeNull();
  });
  it("drops the Authorization header on a cross-origin redirect", () => {
    const h = { Authorization: "Bearer t" };
    expect(headersForHop("https://a.example", new URL("https://a.example/x"), h)).toEqual(h);
    expect(headersForHop("https://a.example", new URL("https://b.example/x"), h)).toEqual({});
  });
});

describe("login throttling", () => {
  it("locks after the limit, counts parallel guesses, and clears on success", async () => {
    await Promise.all(Array.from({ length: THROTTLE_RULES["customer-email"].max }, () => countFailure(db, "customer-email", "a@example.com")));
    expect(await lockedUntil(db, "customer-email", "A@example.com")).not.toBeNull();
    await clearFailures(db, "customer-email", "a@example.com");
    expect(await lockedUntil(db, "customer-email", "a@example.com")).toBeNull();
  });
  it("resets after the window passes", async () => {
    const t0 = new Date(Date.now() - 20 * 60_000);
    for (let i = 0; i < 4; i++) await countFailure(db, "customer-email", "w@example.com", t0);
    await countFailure(db, "customer-email", "w@example.com");
    expect(await lockedUntil(db, "customer-email", "w@example.com")).toBeNull();
  });
  it("sign-in locks unknown and known emails alike and refuses even the right password while locked", async () => {
    await signUp(db, { email: "k@example.com", password: "a fine long passphrase" });
    for (const email of ["k@example.com", "nobody@example.com"]) {
      for (let i = 0; i < 5; i++) expect(await signIn(db, { email, password: "wrong wrong wrong" })).toEqual({ ok: false, error: BAD_CREDENTIALS });
      expect(await signIn(db, { email, password: "a fine long passphrase" })).toEqual({ ok: false, error: THROTTLED });
    }
  });
  it("locks a client IP across different emails", async () => {
    for (let i = 0; i < 30; i++) await signIn(db, { email: `u${i}@example.com`, password: "wrong wrong wrong" }, { ip: "7.7.7.7" });
    expect(await signIn(db, { email: "fresh@example.com", password: "x" }, { ip: "7.7.7.7" })).toEqual({ ok: false, error: THROTTLED });
  });
  it("sign-up gives the same refusal for any existing record and stores no raw email or IP in the throttle table", async () => {
    await signUp(db, { email: "z@example.com", password: "a fine long passphrase" });
    const r = await signUp(db, { email: "z@example.com", password: "another long passphrase" }, { ip: "8.8.8.8" });
    expect(r).toMatchObject({ ok: false });
    await countFailure(db, "customer-email", "z@example.com");
    const rows = await db.authThrottle.findMany();
    expect(JSON.stringify(rows)).not.toContain("z@example.com");
    expect(JSON.stringify(rows)).not.toContain("8.8.8.8");
  });
});

describe("owner sessions", () => {
  it("issues random hashed tokens, expires them and revokes them on logout", async () => {
    const a = await issueAdminSession(db), b = await issueAdminSession(db);
    expect(a.token).not.toBe(b.token);
    expect(a.token.length).toBeGreaterThanOrEqual(43);
    expect(JSON.stringify(await db.adminSession.findMany())).not.toContain(a.token);
    expect(await isValidAdminToken(a.token, db)).toBe(true);
    await revokeAdminToken(a.token, db);
    expect(await isValidAdminToken(a.token, db)).toBe(false);
    expect(await isValidAdminToken(b.token, db, new Date(Date.now() + 9 * 3_600_000))).toBe(false);
    expect(await isValidAdminToken("forged", db)).toBe(false);
  });
  it("checks the password in constant time and refuses an unset one", () => {
    const saved = process.env.ADMIN_PASSWORD;
    process.env.ADMIN_PASSWORD = "right-password-1";
    expect(checkPassword("right-password-1")).toBe(true);
    expect(checkPassword("right-password-")).toBe(false);
    process.env.ADMIN_PASSWORD = "";
    expect(checkPassword("")).toBe(false);
    process.env.ADMIN_PASSWORD = saved;
  });
});

describe("payments", () => {
  it("refuses a live Stripe key unless the owner authorised it", () => {
    const saved = process.env.STRIPE_SECRET_KEY;
    try {
      process.env.STRIPE_SECRET_KEY = "sk_live_dummy";
      expect(() => getStripe()).toThrow("Live Stripe key refused");
      expect(() => getStripe({ allowLive: false })).toThrow("refused");
      process.env.STRIPE_SECRET_KEY = "sk_test_dummy";
      expect(getStripe()).toBeTruthy();
      process.env.STRIPE_SECRET_KEY = "";
      expect(() => getStripe()).toThrow("not configured");
    } finally { process.env.STRIPE_SECRET_KEY = saved; }
  });
  it("rejects NaN, fractional and negative refund amounts", () => {
    for (const bad of [NaN, 0, -5, 1.5, Infinity]) expect(refundAmountProblem(bad)).not.toBeNull();
    expect(refundAmountProblem(500)).toBeNull();
  });
  it("two concurrent refunds cannot exceed the order total, and a release gives the amount back", async () => {
    const o = await db.order.create({ data: { number: "SM-20261207-AAAAAA", email: "r@example.com", subtotalCents: 1000, totalCents: 1000, shippingAddress: {}, stripePaymentIntent: "pi_x", status: "PAID" } });
    const results = await Promise.all([reserveRefund(db, o.id, 600), reserveRefund(db, o.id, 600)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    await releaseRefund(db, o.id, 600);
    expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).refundedCents).toBe(0);
    expect(await reserveRefund(db, o.id, 1001)).toBeNull();
  });
  it("flags a paid amount that differs from the order total", async () => {
    const o = await db.order.create({ data: { number: "SM-20261207-BBBBBB", email: "p@example.com", subtotalCents: 1000, totalCents: 1000, shippingAddress: {}, stripeSessionId: "cs_1" } });
    await markOrderPaid(db, { id: "cs_1", payment_status: "paid", amount_total: 1 } as never);
    const notes = await db.orderEvent.findMany({ where: { orderId: o.id, type: "NOTE" } });
    expect(notes).toHaveLength(1);
    expect(notes[0].message).toContain("differs");
  });
  it("first-order codes need a signed-in account", () => {
    const coupon = { code: "WELCOME", type: "FIXED" as const, value: 500, active: true, firstOrderOnly: true };
    const cart = { subtotalCents: 5000, lines: [], isFirstOrder: true };
    expect(applyCoupon(coupon, { ...cart, isGuest: true })).toMatchObject({ ok: false, reason: expect.stringContaining("Sign in") });
    expect(applyCoupon(coupon, cart)).toMatchObject({ ok: true });
  });
});

describe("customer privacy", () => {
  it("tracking needs number and email, hides internal events and the address, and throttles guessing", async () => {
    const o = await db.order.create({ data: { number: "SM-20261207-CCCCCC", email: "Buyer@Example.com", subtotalCents: 1000, totalCents: 1000, shippingAddress: { line1: "1 Secret St" }, status: "PAID" } });
    await db.orderEvent.createMany({ data: [
      { orderId: o.id, type: "PAID", message: "payment confirmed by Stripe webhook" },
      { orderId: o.id, type: "NOTE", message: "coupon X reached its limit; review this order" },
      { orderId: o.id, type: "SUPPLIER_FAILED", message: "cj failed: exceeds per-order supplier cap" },
    ] });
    const ok = await lookupOrder(db, { number: "sm-20261207-cccccc", email: "buyer@example.com", ip: "5.5.5.5" });
    expect(ok.ok).toBe(true);
    const text = JSON.stringify(ok);
    expect(text).toContain("Payment confirmed");
    for (const leak of ["Secret St", "review this order", "cj failed", "Stripe", "Buyer@Example"]) expect(text).not.toContain(leak);
    expect(await lookupOrder(db, { number: "SM-20261207-CCCCCC", email: "other@example.com", ip: null })).toEqual({ ok: false, reason: "not-found" });
    expect(await lookupOrder(db, { number: "SM-20261207-CCCCCC", email: "", ip: null })).toEqual({ ok: false, reason: "invalid" });
    for (let i = 0; i < 30; i++) await lookupOrder(db, { number: "SM-20261207-DDDDDD", email: "x@example.com", ip: "6.6.6.6" });
    expect(await lookupOrder(db, { number: "SM-20261207-CCCCCC", email: "buyer@example.com", ip: "6.6.6.6" })).toEqual({ ok: false, reason: "throttled" });
  });
});

describe("HTTP hardening", () => {
  it("sets a restrictive CSP, no-store on owner and API routes, and no X-Powered-By", async () => {
    const cfg = (await import("../../../next.config")).default;
    expect(cfg.poweredByHeader).toBe(false);
    const rules = await cfg.headers!();
    const all = rules.find((r) => r.source === "/:path*")!.headers;
    const csp = all.find((h) => h.key === "Content-Security-Policy")!.value;
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("form-action 'self' https://checkout.stripe.com");
    expect(csp).not.toMatch(/script-src[^;]*\*/);
    for (const src of ["/admin/:path*", "/api/:path*"]) {
      expect(rules.find((r) => r.source === src)!.headers).toContainEqual({ key: "Cache-Control", value: "no-store" });
    }
  });
  it("adds HSTS in production only", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.resetModules();
    const prod = (await import("../../../next.config")).default;
    const prodHeaders = (await prod.headers!()).find((r) => r.source === "/:path*")!.headers;
    expect(prodHeaders.find((h) => h.key === "Strict-Transport-Security")?.value).toContain("max-age=31536000");
    vi.unstubAllEnvs();
  });
});
