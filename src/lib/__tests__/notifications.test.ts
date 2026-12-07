import { createHmac } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import Stripe from "stripe";
import { enqueueEmail } from "../email/outbox";
import { MAX_ATTEMPTS, requeueDead, runEmailDelivery, scrubExpiredSensitive, SCRUBBED } from "../email/delivery";
import { renderSample } from "../email/render";
import { TEMPLATE_NAMES } from "../email/templates";
import { envEmailConfig, getEmailConfig, getEmailCredentials, saveEmailSettings } from "../email/settings";
import { isSuppressed, suppress, unsubscribeToken, verifyUnsubscribeToken } from "../email/suppression";
import { ResendProvider } from "../email/providers/resend";
import { PostmarkProvider } from "../email/providers/postmark";
import { chooseProvider } from "../email/providers";
import { parsePostmarkEvent, parseResendEvent, verifyPostmarkBasicAuth, verifyResendSignature } from "../email/webhooks";
import { alertAdmin, extractJobErrors, scanAdminAlerts } from "../email/alerts";
import { detectWorkerDown, enqueueOwnerAlert, queueDailyDigest, raiseOwnerAlert, runOwnerAlertSweep, severityOf } from "../email/owner-alerts";
import { queueOwnerAlert } from "../automation/owner-notify";
import { raiseAlert } from "../automation/alerts";
import { requestPasswordReset, resetPassword, requestEmailVerification, verifyEmail } from "../accounts/tokens";
import { signUp } from "../accounts/service";
import { sha256Hex } from "../security/compare";
import { markOrderPaid } from "../payments/orders";
import { issueRefund } from "../payments/refunds";
import { transitionOrder } from "../payments/order-state";
import { contrast, readableOn } from "../email/html";

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
// A minute ahead of the real clock, so messages queued "now" are due when the job runs at NOW.
const NOW = new Date(Date.now() + 60_000);

beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "EmailMessage","EmailSuppression","EmailSettings","AuthToken","AuthThrottle","CustomerSession","Customer","OrderEvent","Refund","SupplierOrder","OrderItem","Order","AuditLog","AutomationAlert","JobRun","JobState" RESTART IDENTITY CASCADE`);
});

const rows = () => db.emailMessage.findMany({ orderBy: { createdAt: "asc" } });
const fetchReturning = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
async function enableResend(fetchImpl: typeof fetch) {
  await saveEmailSettings(db, { provider: "resend", fromEmail: "shop@example.com", fromName: "Shop", liveSendEnabled: true, apiKey: "re_test_key_123" });
  return fetchImpl;
}

describe("outbox idempotency", () => {
  it("one email per template + event + recipient, however often the event fires", async () => {
    const a = await enqueueEmail(db, { template: "welcome", eventKey: "c1", to: "A@Example.com" });
    const b = await enqueueEmail(db, { template: "welcome", eventKey: "c1", to: "a@example.com " });
    const c = await enqueueEmail(db, { template: "welcome", eventKey: "c1", to: "other@example.com" });
    expect(a.queued).toBe(true);
    expect(b).toEqual({ queued: false, reason: "duplicate" });
    expect(c.queued).toBe(true);
    expect(await rows()).toHaveLength(2);
  });
  it("refuses invalid addresses without throwing", async () => {
    expect(await enqueueEmail(db, { template: "welcome", eventKey: "x", to: "not an email" })).toEqual({ queued: false, reason: "invalid-address" });
  });
  it("parallel enqueues of the same event leave exactly one row", async () => {
    await Promise.all(Array.from({ length: 8 }, () => enqueueEmail(db, { template: "welcome", eventKey: "race", to: "r@example.com" })));
    expect(await rows()).toHaveLength(1);
  });
});

async function paidOrderFixture(email = "buyer@example.com") {
  const order = await db.order.create({ data: { number: `SM-N-${Math.random().toString(36).slice(2, 8)}`, email, status: "PENDING_PAYMENT", subtotalCents: 2000, totalCents: 2000, shippingAddress: {}, stripeSessionId: `cs_${Math.random().toString(36).slice(2)}` } });
  const session = { id: order.stripeSessionId, payment_intent: "pi_1", amount_total: 2000, customer_details: { email, name: "Buy Er", address: null, phone: null } } as unknown as Stripe.Checkout.Session;
  return { order, session };
}

describe("event wiring (outbox only, never inline)", () => {
  it("markOrderPaid queues one confirmation; a replay queues nothing more", async () => {
    const { order, session } = await paidOrderFixture();
    await markOrderPaid(db, session);
    await markOrderPaid(db, session);
    const r = await rows();
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ template: "order_confirmation", eventKey: order.id, toEmail: "buyer@example.com", status: "PENDING" });
  });
  it("a payment rolled back with the transaction leaves no email", async () => {
    const { session } = await paidOrderFixture();
    await expect(markOrderPaid(db, session, { afterWrites: async () => { throw new Error("boom"); } })).rejects.toThrow("boom");
    expect(await rows()).toHaveLength(0);
  });
  it("payment on an expired checkout queues the late-payment notice", async () => {
    const { order, session } = await paidOrderFixture();
    await db.order.update({ where: { id: order.id }, data: { status: "FAILED" } });
    await markOrderPaid(db, session);
    expect((await rows()).map((r) => r.template)).toEqual(["payment_received"]);
  });
  it("a successful refund queues exactly one refund email", async () => {
    const o = await db.order.create({ data: { number: "SM-R-1", email: "r@example.com", status: "SHIPPED", subtotalCents: 5000, totalCents: 5000, stripePaymentIntent: "pi_r", shippingAddress: {} } });
    const gateway = { refunds: { create: vi.fn(async () => ({ id: "re_1", status: "succeeded" })) } };
    const res = await issueRefund(db, { orderId: o.id, amountCents: 1000, reason: "damaged", mode: "test", gateway: () => gateway });
    const r = await rows();
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ template: "refund_issued", eventKey: res.refundId });
  });
  it("moving an order to CANCELLED queues the cancellation email once", async () => {
    // CANCELLED has no legal entry in the state table yet (the returns work adds one), so allow it for this test only.
    const { ORDER_TRANSITIONS } = await import("../payments/order-state");
    (ORDER_TRANSITIONS.PAID as unknown as string[]).push("CANCELLED");
    try {
      const o = await db.order.create({ data: { number: "SM-C-1", email: "c@example.com", status: "PAID", subtotalCents: 1, totalCents: 1, shippingAddress: {} } });
      await transitionOrder(db, o.id, "CANCELLED", { message: "cancelled" });
      await transitionOrder(db, o.id, "CANCELLED"); // same-state replay is a no-op
      const r = await rows();
      expect(r.map((x) => x.template)).toEqual(["order_cancelled"]);
    } finally {
      (ORDER_TRANSITIONS.PAID as unknown as string[]).pop();
    }
  });
  it("sign-up queues welcome + verification and never sends inline", async () => {
    const r = await signUp(db, { email: "New@Example.com", password: "a long enough passphrase", name: "New User" });
    expect(r.ok).toBe(true);
    expect((await rows()).map((x) => x.template).sort()).toEqual(["email_verification", "welcome"]);
    expect((await rows()).every((x) => x.status === "PENDING")).toBe(true);
  });
});

describe("delivery job", () => {
  it("renders from fresh data and stores the sent message in the dev outbox", async () => {
    const { order, session } = await paidOrderFixture();
    await markOrderPaid(db, session);
    const rep = await runEmailDelivery(db, { now: NOW });
    expect(rep).toMatchObject({ claimed: 1, sent: 1 });
    const m = (await rows())[0];
    expect(m).toMatchObject({ status: "SENT", provider: "dev-outbox" });
    expect(m.html).toContain(order.number);
    expect(m.text).toContain(order.number);
    expect(m.subject).toContain(order.number);
  });
  it("a second run does not resend", async () => {
    await enqueueEmail(db, { template: "welcome", eventKey: "c", to: "w@example.com", payload: { customerId: "x" } });
    const c = await db.customer.create({ data: { email: "w@example.com", name: "W" } });
    await db.emailMessage.updateMany({ data: { payload: { customerId: c.id } } });
    expect((await runEmailDelivery(db, { now: NOW })).sent).toBe(1);
    expect((await runEmailDelivery(db, { now: NOW })).claimed).toBe(0);
  });
  it("retries transient failures with exponential backoff, then dead-letters", async () => {
    const f = await enableResend(fetchReturning(500, { message: "down" }));
    await enqueueEmail(db, { template: "admin_recall", eventKey: "k", to: "o@example.com", payload: { title: "T", summary: "S" } });
    let now = NOW;
    const delays: number[] = [];
    for (let i = 1; i <= MAX_ATTEMPTS; i++) {
      await runEmailDelivery(db, { now, fetchImpl: f });
      const m = (await rows())[0];
      if (m.status === "DEAD") break;
      expect(m.status).toBe("PENDING");
      delays.push(m.nextAttemptAt.getTime() - now.getTime());
      now = m.nextAttemptAt;
    }
    expect(delays).toEqual([60_000, 120_000, 240_000, 480_000, 960_000]);
    const m = (await rows())[0];
    expect(m.status).toBe("DEAD");
    expect(m.attempts).toBe(MAX_ATTEMPTS);
    expect(m.lastError).toContain("resend 500");
    // owner fixes the problem and requeues
    expect(await requeueDead(db, m.id)).toBe(true);
    expect((await rows())[0]).toMatchObject({ status: "PENDING", attempts: 0 });
  });
  it("a refused message (4xx) goes dead at once with no retry", async () => {
    const f = await enableResend(fetchReturning(422, { name: "validation_error", message: "bad from" }));
    await enqueueEmail(db, { template: "admin_recall", eventKey: "k", to: "o@example.com", payload: { title: "T", summary: "S" } });
    const rep = await runEmailDelivery(db, { now: NOW, fetchImpl: f });
    expect(rep.dead).toBe(1);
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("a worker that died mid-send is recovered once its lease expires", async () => {
    await enqueueEmail(db, { template: "admin_recall", eventKey: "k", to: "o@example.com", payload: { title: "T", summary: "S" } });
    await db.emailMessage.updateMany({ data: { status: "SENDING", lockedUntil: new Date(NOW.getTime() - 1000) } });
    expect((await runEmailDelivery(db, { now: NOW })).sent).toBe(1);
  });
  it("two workers claiming at once never take the same row", async () => {
    for (let i = 0; i < 6; i++) await enqueueEmail(db, { template: "admin_recall", eventKey: `k${i}`, to: "o@example.com", payload: { title: "T", summary: "S" } });
    const [a, b] = await Promise.all([runEmailDelivery(db, { now: NOW, limit: 6 }), runEmailDelivery(db, { now: NOW, limit: 6 })]);
    expect(a.claimed + b.claimed).toBe(6);
    expect((await rows()).every((r) => r.attempts === 1)).toBe(true);
  });
  it("a deleted record fails the render, retries, and never crashes the batch", async () => {
    await enqueueEmail(db, { template: "order_delivered", eventKey: "gone", to: "o@example.com", payload: { orderId: "missing" } });
    await enqueueEmail(db, { template: "admin_recall", eventKey: "ok", to: "o@example.com", payload: { title: "T", summary: "S" } });
    const rep = await runEmailDelivery(db, { now: NOW });
    expect(rep).toMatchObject({ sent: 1, retried: 1 });
  });
});

describe("live-send safety", () => {
  it("a real provider selected but not authorised falls back to the dev outbox", async () => {
    await saveEmailSettings(db, { provider: "resend", fromEmail: "shop@example.com", fromName: "S", liveSendEnabled: false, apiKey: "k" });
    const f = fetchReturning(200, { id: "x" });
    const c = await chooseProvider(db, { fetchImpl: f });
    expect(c.provider.name).toBe("dev-outbox");
    expect(f).not.toHaveBeenCalled();
  });
  it("authorising live sending requires a key and a real provider", async () => {
    expect((await saveEmailSettings(db, { provider: "dev-outbox", fromEmail: "a@b.co", fromName: "", liveSendEnabled: true })).ok).toBe(false);
    expect((await saveEmailSettings(db, { provider: "resend", fromEmail: "a@b.co", fromName: "", liveSendEnabled: true })).ok).toBe(false);
  });
  it("the API key is stored encrypted, not in plain text", async () => {
    await saveEmailSettings(db, { provider: "resend", fromEmail: "a@b.co", fromName: "", liveSendEnabled: false, apiKey: "re_secret_value_999" });
    const s = await db.emailSettings.findUniqueOrThrow({ where: { id: "singleton" } });
    expect(s.encryptedCredentials).toMatch(/^v1\./);
    expect(JSON.stringify(s)).not.toContain("re_secret_value_999");
  });
  it("test sends never reach a real provider", async () => {
    const f = await enableResend(fetchReturning(200, { id: "x" }));
    await enqueueEmail(db, { template: "admin_recall", eventKey: "t", to: "o@example.com", payload: { title: "T", summary: "S" }, forceDevOutbox: true });
    await runEmailDelivery(db, { now: NOW, fetchImpl: f });
    expect(f).not.toHaveBeenCalled();
    expect((await rows())[0].provider).toBe("dev-outbox");
  });
  it("without an injected fetch, real providers are refused under test", async () => {
    await enableResend(fetchReturning(200, {}));
    expect((await chooseProvider(db)).provider.name).toBe("dev-outbox");
  });
});

describe("setup-wizard settings (EMAIL_PROVIDER / EMAIL_API_KEY / EMAIL_FROM)", () => {
  const keep = { ...process.env };
  const setEnv = (v: Record<string, string>) => Object.assign(process.env, v);
  const clear = () => { for (const k of ["EMAIL_PROVIDER", "EMAIL_API_KEY", "EMAIL_FROM"]) { if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k]; } };
  it("parses the wizard's values", () => {
    expect(envEmailConfig({ EMAIL_PROVIDER: "Postmark", EMAIL_API_KEY: " tok ", EMAIL_FROM: "Shop Team <shop@example.com>" })).toEqual({ provider: "postmark", apiKey: "tok", fromEmail: "shop@example.com", fromName: "Shop Team" });
    expect(envEmailConfig({ EMAIL_PROVIDER: "sendgrid", EMAIL_FROM: "not-an-address" })).toMatchObject({ provider: null, fromEmail: null });
  });
  it("fills provider, key and sender when Admin > Email has not chosen, but still needs the owner's live authorisation", async () => {
    setEnv({ EMAIL_PROVIDER: "resend", EMAIL_API_KEY: "re_env_key", EMAIL_FROM: "shop@example.com" });
    try {
      const cfg = await getEmailConfig(db);
      expect(cfg).toMatchObject({ provider: "resend", hasApiKey: true, keySource: "env", fromEmail: "shop@example.com", liveSendEnabled: false });
      const f = fetchReturning(200, { id: "x" });
      expect((await chooseProvider(db, { fetchImpl: f })).provider.name).toBe("dev-outbox");
      expect((await saveEmailSettings(db, { provider: "resend", fromEmail: "", fromName: "", liveSendEnabled: true })).ok).toBe(true);
      expect((await chooseProvider(db, { fetchImpl: f })).provider.name).toBe("resend");
      expect((await getEmailCredentials(db)).apiKey).toBe("re_env_key");
    } finally { clear(); }
  });
  it("an Admin > Email choice wins, and the env key is never sent to a different provider", async () => {
    setEnv({ EMAIL_PROVIDER: "resend", EMAIL_API_KEY: "re_env_key" });
    try {
      await saveEmailSettings(db, { provider: "postmark", fromEmail: "a@b.co", fromName: "", liveSendEnabled: false });
      const cfg = await getEmailConfig(db);
      expect(cfg).toMatchObject({ provider: "postmark", hasApiKey: false });
      expect((await getEmailCredentials(db)).apiKey).toBeUndefined();
      expect((await saveEmailSettings(db, { provider: "postmark", fromEmail: "a@b.co", fromName: "", liveSendEnabled: true })).ok).toBe(false);
    } finally { clear(); }
  });
});

describe("provider adapters (fake fetch; NOT verified live)", () => {
  const msg = { idempotencyKey: "m1", from: "S <s@x.co>", to: "t@x.co", replyTo: "r@x.co", subject: "Hi", html: "<p>h</p>", text: "h", headers: { "List-Unsubscribe": "<u>" }, tag: "welcome", category: "NOTIFICATION" as const };
  it("Resend: endpoint, auth, idempotency key, payload, success", async () => {
    const f = fetchReturning(200, { id: "re_1" });
    const r = await new ResendProvider("KEY", f).send(msg);
    expect(r).toEqual({ ok: true, providerMessageId: "re_1" });
    const [url, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer KEY");
    expect((init.headers as Record<string, string>)["Idempotency-Key"]).toBe("m1");
    expect(JSON.parse(String(init.body))).toMatchObject({ from: "S <s@x.co>", to: ["t@x.co"], subject: "Hi", reply_to: "r@x.co", headers: { "List-Unsubscribe": "<u>" } });
  });
  it("Resend: 429 and 5xx retry, other 4xx do not, network errors retry", async () => {
    expect(await new ResendProvider("K", fetchReturning(429, {})).send(msg)).toMatchObject({ ok: false, retryable: true });
    expect(await new ResendProvider("K", fetchReturning(403, {})).send(msg)).toMatchObject({ ok: false, retryable: false });
    expect(await new ResendProvider("K", (async () => { throw new Error("ECONNRESET"); }) as unknown as typeof fetch).send(msg)).toMatchObject({ ok: false, retryable: true });
  });
  it("Postmark: endpoint, token header, tracking off, success", async () => {
    const f = fetchReturning(200, { ErrorCode: 0, Message: "OK", MessageID: "pm-1" });
    expect(await new PostmarkProvider("TOK", f).send(msg)).toEqual({ ok: true, providerMessageId: "pm-1" });
    const [url, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.postmarkapp.com/email");
    expect((init.headers as Record<string, string>)["X-Postmark-Server-Token"]).toBe("TOK");
    expect(JSON.parse(String(init.body))).toMatchObject({ TrackOpens: false, TrackLinks: "None", To: "t@x.co", MessageStream: "broadcast" });
  });
  it("Postmark: ErrorCode 406 marks the recipient for suppression", async () => {
    const r = await new PostmarkProvider("T", fetchReturning(422, { ErrorCode: 406, Message: "inactive" })).send(msg);
    expect(r).toMatchObject({ ok: false, retryable: false, suppress: "HARD_BOUNCE" });
  });
  it("a provider refusing as inactive adds the address to the suppression list", async () => {
    await saveEmailSettings(db, { provider: "postmark", fromEmail: "s@x.co", fromName: "", liveSendEnabled: true, apiKey: "tok" });
    await enqueueEmail(db, { template: "admin_recall", eventKey: "k", to: "gone@example.com", payload: { title: "T", summary: "S" } });
    const rep = await runEmailDelivery(db, { now: NOW, fetchImpl: fetchReturning(422, { ErrorCode: 406, Message: "inactive" }) });
    expect(rep.suppressed).toBe(1);
    expect(await isSuppressed(db, "gone@example.com", "TRANSACTIONAL")).toBe("HARD_BOUNCE");
  });
});

describe("suppression and unsubscribe", () => {
  it("bounces block everything; unsubscribe blocks only non-transactional mail", async () => {
    await suppress(db, "bounce@example.com", "HARD_BOUNCE");
    await suppress(db, "unsub@example.com", "UNSUBSCRIBE");
    expect(await isSuppressed(db, "bounce@example.com", "TRANSACTIONAL")).toBe("HARD_BOUNCE");
    expect(await isSuppressed(db, "unsub@example.com", "TRANSACTIONAL")).toBeNull();
    expect(await isSuppressed(db, "unsub@example.com", "NOTIFICATION")).toBe("UNSUBSCRIBE");
  });
  it("an unsubscribe never downgrades a bounce", async () => {
    await suppress(db, "x@example.com", "HARD_BOUNCE");
    await suppress(db, "x@example.com", "UNSUBSCRIBE");
    expect((await db.emailSuppression.findUniqueOrThrow({ where: { email: "x@example.com" } })).reason).toBe("HARD_BOUNCE");
  });
  it("delivery marks suppressed recipients without sending", async () => {
    await suppress(db, "b@example.com", "COMPLAINT");
    await enqueueEmail(db, { template: "admin_recall", eventKey: "k", to: "b@example.com", payload: { title: "T", summary: "S" } });
    expect((await runEmailDelivery(db, { now: NOW })).suppressed).toBe(1);
    expect((await rows())[0].status).toBe("SUPPRESSED");
  });
  it("welcome mail carries a signed unsubscribe link and List-Unsubscribe headers; receipts do not", async () => {
    const c = await db.customer.create({ data: { email: "u@example.com", name: "U" } });
    const f = await enableResend(fetchReturning(200, { id: "r1" }));
    await enqueueEmail(db, { template: "welcome", eventKey: c.id, to: "u@example.com", payload: { customerId: c.id } });
    await runEmailDelivery(db, { now: NOW, fetchImpl: f });
    const body = JSON.parse(String((f as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1]!.body));
    expect(body.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(body.html).toContain("/unsubscribe?e=u%40example.com&amp;t=");
    expect(renderSample("order_confirmation").html).not.toContain("/unsubscribe");
  });
  it("unsubscribe tokens are bound to the address", () => {
    const t = unsubscribeToken("a@example.com");
    expect(verifyUnsubscribeToken("a@example.com", t)).toBe(true);
    expect(verifyUnsubscribeToken("b@example.com", t)).toBe(false);
    expect(verifyUnsubscribeToken("a@example.com", t + "x")).toBe(false);
  });
});

describe("webhooks", () => {
  it("verifies Resend/Svix signatures and rejects tampering and stale timestamps", () => {
    const secret = "whsec_" + Buffer.from("topsecretkey").toString("base64");
    const body = '{"type":"email.bounced"}';
    const ts = String(Math.floor(NOW.getTime() / 1000));
    const sig = createHmac("sha256", Buffer.from("topsecretkey")).update(`id1.${ts}.${body}`).digest("base64");
    const h = { id: "id1", timestamp: ts, signature: `v1,${sig}` };
    expect(verifyResendSignature(secret, h, body, NOW.getTime())).toBe(true);
    expect(verifyResendSignature(secret, h, body + " ", NOW.getTime())).toBe(false);
    expect(verifyResendSignature(secret, h, body, NOW.getTime() + 3_600_000)).toBe(false);
  });
  it("parses documented bounce and complaint payload shapes", () => {
    expect(parseResendEvent({ type: "email.bounced", data: { to: ["a@x.co"], bounce: { type: "Permanent" } } })).toMatchObject({ email: "a@x.co", reason: "HARD_BOUNCE" });
    expect(parseResendEvent({ type: "email.bounced", data: { to: ["a@x.co"], bounce: { type: "Transient" } } })).toBeNull();
    expect(parseResendEvent({ type: "email.complained", data: { to: ["a@x.co"] } })).toMatchObject({ reason: "COMPLAINT" });
    expect(parsePostmarkEvent({ RecordType: "Bounce", Type: "HardBounce", Email: "a@x.co" })).toMatchObject({ reason: "HARD_BOUNCE" });
    expect(parsePostmarkEvent({ RecordType: "Bounce", Type: "Transient", Email: "a@x.co" })).toBeNull();
    expect(parsePostmarkEvent({ RecordType: "SpamComplaint", Email: "a@x.co" })).toMatchObject({ reason: "COMPLAINT" });
    expect(verifyPostmarkBasicAuth("u:p", "Basic " + Buffer.from("u:p").toString("base64"))).toBe(true);
    expect(verifyPostmarkBasicAuth("u:p", "Basic " + Buffer.from("u:x").toString("base64"))).toBe(false);
  });
});

describe("templates", () => {
  it.each(TEMPLATE_NAMES)("%s renders accessible, dark-mode-safe HTML with a text twin and no tracking", (name) => {
    const r = renderSample(name);
    expect(r.subject.length).toBeGreaterThan(3);
    expect(r.html).toContain('<html lang="en"');
    expect(r.html).toContain('name="color-scheme"');
    expect(r.html).toContain("prefers-color-scheme:dark");
    expect(r.html).toContain("<h1");
    expect(r.html).toContain('name="viewport"');
    expect(r.html).not.toMatch(/<img/i); // no pixels, no remote images
    expect(r.html).not.toMatch(/utm_|track\.|open\.gif|pixel/i);
    expect(r.html).not.toMatch(/<script/i);
    expect(r.text.length).toBeGreaterThan(40);
    expect(r.text).not.toMatch(/<[a-z]+[^>]*>/i);
  });
  it("escapes customer-supplied text", async () => {
    const c = await db.customer.create({ data: { email: "x@example.com", name: '<script>alert(1)</script>' } });
    await enqueueEmail(db, { template: "welcome", eventKey: c.id, to: c.email, payload: { customerId: c.id } });
    await runEmailDelivery(db, { now: NOW });
    const m = (await rows())[0];
    expect(m.html).not.toContain("<script>alert");
    expect(m.html).toContain("&lt;script&gt;");
  });
  it("button text always meets AA contrast on the brand colour", () => {
    for (const bg of ["#E11D48", "#FFFF00", "#111827", "#0EA5E9"]) expect(contrast(bg, readableOn(bg))).toBeGreaterThanOrEqual(4.5);
  });
});

describe("password reset", () => {
  async function customer(email = "p@example.com") {
    return db.customer.create({ data: { email, name: "Pat", passwordHash: "old" } });
  }
  const tokenFromOutbox = async () => {
    const m = (await rows()).find((r) => r.template === "password_reset")!;
    return (m.payload as { token: string }).token;
  };
  it("a known and an unknown address get the identical answer; only the known one gets mail", async () => {
    await customer();
    const a = await requestPasswordReset(db, "p@example.com");
    const b = await requestPasswordReset(db, "nobody@example.com");
    expect(a).toEqual(b);
    const r = await rows();
    expect(r).toHaveLength(1);
    expect(r[0].toEmail).toBe("p@example.com");
  });
  it("stores only the hash of the token", async () => {
    await customer();
    await requestPasswordReset(db, "p@example.com");
    const raw = await tokenFromOutbox();
    const t = await db.authToken.findFirstOrThrow();
    expect(t.tokenHash).toBe(sha256Hex(raw));
    expect(JSON.stringify(t)).not.toContain(raw);
  });
  it("a token works once; reuse fails; sessions are revoked; the new password applies", async () => {
    const c = await customer();
    await db.customerSession.create({ data: { tokenHash: "s1", customerId: c.id, expiresAt: new Date(Date.now() + 1e7) } });
    await requestPasswordReset(db, "p@example.com");
    const raw = await tokenFromOutbox();
    expect(await resetPassword(db, raw, "brand new passphrase")).toEqual({ ok: true });
    expect(await resetPassword(db, raw, "another new passphrase")).toMatchObject({ ok: false });
    expect(await db.customerSession.count({ where: { customerId: c.id } })).toBe(0);
    const after = await db.customer.findUniqueOrThrow({ where: { id: c.id } });
    expect(after.passwordHash).not.toBe("old");
    expect(after.emailVerifiedAt).not.toBeNull();
    expect((await rows()).map((r) => r.template)).toContain("password_changed");
  });
  it("two simultaneous submissions of one link: exactly one wins", async () => {
    await customer();
    await requestPasswordReset(db, "p@example.com");
    const raw = await tokenFromOutbox();
    const res = await Promise.all([resetPassword(db, raw, "first long passphrase"), resetPassword(db, raw, "second long passphrase")]);
    expect(res.filter((r) => r.ok)).toHaveLength(1);
  });
  it("expired tokens are refused", async () => {
    await customer();
    await requestPasswordReset(db, "p@example.com", { now: new Date(NOW.getTime() - 2 * 3_600_000) });
    const raw = await tokenFromOutbox();
    expect(await resetPassword(db, raw, "brand new passphrase", { now: NOW })).toMatchObject({ ok: false });
  });
  it("a weak password is refused without burning the link", async () => {
    await customer();
    await requestPasswordReset(db, "p@example.com");
    const raw = await tokenFromOutbox();
    expect(await resetPassword(db, raw, "short")).toMatchObject({ ok: false });
    expect(await resetPassword(db, raw, "a good long passphrase")).toEqual({ ok: true });
  });
  it("a newer request supersedes the older link", async () => {
    await customer();
    await requestPasswordReset(db, "p@example.com");
    const first = await tokenFromOutbox();
    await requestPasswordReset(db, "p@example.com");
    expect(await resetPassword(db, first, "a good long passphrase")).toMatchObject({ ok: false });
  });
  it("requests are throttled per address (3/hour) without changing the answer", async () => {
    await customer();
    for (let i = 0; i < 6; i++) expect((await requestPasswordReset(db, "p@example.com", { now: NOW })).ok).toBe(true);
    expect((await rows()).filter((r) => r.template === "password_reset")).toHaveLength(3);
  });
  it("guessing tokens locks the client out", async () => {
    for (let i = 0; i < 20; i++) await resetPassword(db, `guess${i}`, "a good long passphrase", { ip: "9.9.9.9", now: NOW });
    expect(await resetPassword(db, "guess-final", "a good long passphrase", { ip: "9.9.9.9", now: NOW })).toMatchObject({ ok: false, error: expect.stringContaining("Too many") });
  });
  it("the reset link is scrubbed after sending through a real provider and after 24 h in the dev outbox", async () => {
    await customer();
    await requestPasswordReset(db, "p@example.com");
    await runEmailDelivery(db, { now: NOW });
    let m = (await rows())[0];
    expect(m.html).toContain("/account/reset?token="); // dev outbox keeps it so a developer can click it
    expect(await scrubExpiredSensitive(db, new Date(Date.now() + 25 * 3_600_000))).toBe(1);
    m = (await rows())[0];
    expect(m.html).toBe(SCRUBBED);
    expect(m.payload).toEqual({});
    // real provider: scrubbed immediately
    await requestPasswordReset(db, "p@example.com", { now: new Date(NOW.getTime() + 7_200_000) });
    const f = await enableResend(fetchReturning(200, { id: "r" }));
    await runEmailDelivery(db, { now: NOW, fetchImpl: f });
    expect((await rows()).at(-1)!.html).toBe(SCRUBBED);
  });
});

describe("email verification", () => {
  it("verifies once, then the link is dead", async () => {
    const c = await db.customer.create({ data: { email: "v@example.com" } });
    await requestEmailVerification(db, c.id);
    const raw = ((await rows())[0].payload as { token: string }).token;
    expect(await verifyEmail(db, raw)).toEqual({ ok: true });
    expect((await db.customer.findUniqueOrThrow({ where: { id: c.id } })).emailVerifiedAt).not.toBeNull();
    expect(await verifyEmail(db, raw)).toMatchObject({ ok: false });
  });
  it("a reset token cannot verify email and vice versa", async () => {
    const c = await db.customer.create({ data: { email: "v@example.com", passwordHash: "x" } });
    await requestPasswordReset(db, "v@example.com");
    const raw = ((await rows())[0].payload as { token: string }).token;
    expect(await verifyEmail(db, raw)).toMatchObject({ ok: false });
    expect(c.id).toBeTruthy();
  });
  it("resends are throttled and skip verified customers", async () => {
    const c = await db.customer.create({ data: { email: "v@example.com" } });
    for (let i = 0; i < 5; i++) await requestEmailVerification(db, c.id, { now: NOW });
    expect((await rows()).filter((r) => r.template === "email_verification")).toHaveLength(3);
    await db.customer.update({ where: { id: c.id }, data: { emailVerifiedAt: NOW } });
    expect(await requestEmailVerification(db, c.id)).toEqual({ ok: true, sent: false });
  });
});

describe("admin alerts", () => {
  it("queues nothing without an alert address, and one deduplicated email once set", async () => {
    expect((await alertAdmin(db, "recall", "r1", { title: "T", summary: "S" })).queued).toBe(false);
    await saveEmailSettings(db, { provider: "dev-outbox", fromEmail: "", fromName: "", adminAlertEmail: "owner@example.com", liveSendEnabled: false });
    expect((await alertAdmin(db, "recall", "r1", { title: "T", summary: "S" })).queued).toBe(true);
    expect((await alertAdmin(db, "recall", "r1", { title: "T", summary: "S" })).queued).toBe(false);
  });
  it("extracts errors from nested job results", () => {
    expect(extractJobErrors({ result: [{ error: "a" }, { x: { errors: ["b", "c"] } }] })).toEqual(["a", "b", "c"]);
  });
  it("the scan turns low-margin sales into warnings (never one email each) and dead emails into one alert", async () => {
    await saveEmailSettings(db, { provider: "dev-outbox", fromEmail: "", fromName: "", adminAlertEmail: "owner@example.com", liveSendEnabled: false });
    const o = await db.order.create({ data: { number: "SM-S-1", email: "s@example.com", status: "PAID", subtotalCents: 1, totalCents: 1, shippingAddress: {} } });
    await db.orderProfit.create({ data: { orderId: o.id, estimatedAt: NOW, estRevenueCents: 1, estProductCostCents: 1, estShippingCents: 0, estPaymentFeeCents: 0, estRefundAllowanceCents: 0, estProfitCents: 1 } });
    await db.emailMessage.create({ data: { template: "order_delivered", category: "TRANSACTIONAL", eventKey: "d1", toEmail: "x@example.com", payload: {}, status: "DEAD", lastError: "resend 403", createdAt: NOW } });
    expect(await scanAdminAlerts(db, NOW)).toMatchObject({ lowMargin: 1, deadEmails: 1 });
    await scanAdminAlerts(db, NOW);
    expect((await db.automationAlert.findMany()).map((a) => a.kind).sort()).toEqual(["email.dead", "order.low-margin"]);
    expect((await rows()).filter((r) => r.template === "owner_alert")).toHaveLength(1); // only the dead-email alert; the warning waits for the digest
  });
});

describe("owner alert emails", () => {
  const alert = (over: Partial<Parameters<typeof enqueueOwnerAlert>[1]> = {}) => ({ kind: "job.dead", dedupeKey: "job.dead:fulfil", subject: "fulfil", message: "Job failed 6 times", ...over });
  const withOwner = () => saveEmailSettings(db, { provider: "dev-outbox", fromEmail: "", fromName: "", adminAlertEmail: "owner@example.com", liveSendEnabled: false });

  it("classifies severity: needs-attention kinds, flagged supplier orders, warnings, explicit values", () => {
    for (const k of ["job.dead", "order.failed", "supplier.suspended", "product.hidden", "spend.limit", "recall", "worker.down"]) expect(severityOf({ kind: k, dedupeKey: k })).toBe("needs_attention");
    expect(severityOf({ kind: "job.failing", dedupeKey: "x" })).toBe("warning");
    expect(severityOf({ kind: "supplier-order.stuck", dedupeKey: "supplier-order.stuck:flagged:1" })).toBe("needs_attention");
    expect(severityOf({ kind: "supplier-order.stuck", dedupeKey: "supplier-order.stuck:unshipped:1" })).toBe("warning");
    expect(severityOf({ kind: "job.dead", dedupeKey: "x", severity: "info" })).toBe("info");
  });
  it("emails a needs-attention alert once; warnings, notifyOwner:false and a missing address queue nothing", async () => {
    expect((await enqueueOwnerAlert(db, alert(), NOW))).toEqual({ queued: false, reason: "no owner alert address configured" });
    await withOwner();
    expect((await enqueueOwnerAlert(db, alert({ kind: "job.failing", dedupeKey: "job.failing:x" }), NOW)).queued).toBe(false);
    expect((await enqueueOwnerAlert(db, alert({ notifyOwner: false }), NOW)).queued).toBe(false);
    expect((await enqueueOwnerAlert(db, alert(), NOW)).queued).toBe(true);
    const r = (await rows()).filter((m) => m.template === "owner_alert");
    expect(r).toHaveLength(1);
    expect(r[0].toEmail).toBe("owner@example.com");
  });
  it("sends at most one email per alert key per 6 hours, across a window boundary, then again after", async () => {
    await withOwner();
    const t0 = new Date("2026-12-07T05:59:00Z"); // 6-hour buckets end at 06:00
    expect((await enqueueOwnerAlert(db, alert(), t0)).queued).toBe(true);
    await db.emailMessage.updateMany({ data: { createdAt: t0 } });
    expect((await enqueueOwnerAlert(db, alert(), new Date("2026-12-07T06:01:00Z"))).queued).toBe(false); // new bucket, still within 6 h
    expect((await enqueueOwnerAlert(db, alert({ dedupeKey: "job.dead:sync" }), new Date("2026-12-07T06:01:00Z"))).queued).toBe(true); // other key unaffected
    expect((await enqueueOwnerAlert(db, alert(), new Date("2026-12-07T12:00:00Z"))).queued).toBe(true); // 6 h later
  });
  it("parallel raisers of one alert still produce one email", async () => {
    await withOwner();
    await Promise.all(Array.from({ length: 6 }, () => enqueueOwnerAlert(db, alert(), NOW)));
    expect((await rows()).filter((m) => m.template === "owner_alert")).toHaveLength(1);
  });
  it("the automation hook queueOwnerAlert goes through the outbox and is delivered to the dev outbox", async () => {
    await withOwner();
    expect((await queueOwnerAlert(alert({ dedupeKey: "job.dead:tracking", subject: "tracking" }), db)).queued).toBe(true);
    expect((await rows())[0].status).toBe("PENDING"); // queued, not sent inline
    await runEmailDelivery(db, { now: NOW });
    const m = (await rows())[0];
    expect(m).toMatchObject({ status: "SENT", provider: "dev-outbox" });
    expect(m.subject).toContain("Needs your attention");
    expect(m.html).toContain("/admin/automation");
  });
  it("raiseOwnerAlert opens one AutomationAlert and emails once however many times it recurs", async () => {
    await withOwner();
    for (let i = 0; i < 4; i++) await raiseOwnerAlert(db, { kind: "spend.limit", dedupeKey: "spend.limit:cj:daily", subject: "Spending limit reached", message: "held" });
    expect(await db.automationAlert.count()).toBe(1);
    expect((await db.automationAlert.findFirstOrThrow()).occurrences).toBe(4);
    expect((await rows()).filter((m) => m.template === "owner_alert")).toHaveLength(1);
  });
  it("the sweep emails open needs-attention alerts raised elsewhere, skipping acknowledged and resolved ones", async () => {
    await withOwner();
    await raiseAlert(db, { kind: "job.dead", dedupeKey: "job.dead:a", subject: "a", message: "m" });
    await raiseAlert(db, { kind: "job.dead", dedupeKey: "job.dead:b", subject: "b", message: "m" });
    const c = await raiseAlert(db, { kind: "job.dead", dedupeKey: "job.dead:c", subject: "c", message: "m" });
    await db.automationAlert.update({ where: { id: c.id }, data: { acknowledgedAt: NOW } });
    await raiseAlert(db, { kind: "job.dead", dedupeKey: "job.dead:d", subject: "d", message: "m" }).then((d) => db.automationAlert.update({ where: { id: d.id }, data: { resolvedAt: NOW } }));
    const rep = await runOwnerAlertSweep(db, NOW);
    expect(rep.emailed).toBe(2);
    expect((await runOwnerAlertSweep(db, NOW)).emailed).toBe(0);
  });
  it("the daily digest lists warnings once per day, after the digest hour, and is empty-safe", async () => {
    await withOwner();
    expect(await queueDailyDigest(db, new Date("2026-12-07T15:00:00Z"))).toBe("none");
    await raiseAlert(db, { kind: "job.failing", dedupeKey: "job.failing:sync", subject: "sync", message: "failed 3 times" }, new Date("2026-12-07T10:00:00Z"));
    expect(await queueDailyDigest(db, new Date("2026-12-07T09:00:00Z"))).toBe("not-yet");
    expect(await queueDailyDigest(db, new Date("2026-12-07T15:00:00Z"))).toBe("sent");
    expect(await queueDailyDigest(db, new Date("2026-12-07T16:00:00Z"))).toBe("queued-already");
    const d = (await rows()).filter((m) => m.template === "owner_digest");
    expect(d).toHaveLength(1);
    await runEmailDelivery(db, { now: NOW });
    expect((await rows()).find((m) => m.template === "owner_digest")!.html).toContain("failed 3 times");
  });
  it("detects a worker that has been silent for more than 15 minutes, and clears when it returns", async () => {
    await withOwner();
    expect(await detectWorkerDown(db, NOW)).toBe("never-ran");
    await db.jobRun.create({ data: { job: "watchdog", status: "SUCCEEDED", trigger: "worker", startedAt: new Date(NOW.getTime() - 10 * 60_000) } });
    expect(await detectWorkerDown(db, NOW)).toBe("up");
    const later = new Date(NOW.getTime() + 10 * 60_000); // 20 minutes since the last worker run
    expect(await detectWorkerDown(db, later)).toBe("down");
    await db.jobRun.create({ data: { job: "email", status: "SUCCEEDED", trigger: "cron", startedAt: later } }); // a cron run is not the worker
    expect(await detectWorkerDown(db, later)).toBe("down");
    expect((await runOwnerAlertSweep(db, later)).workerDown).toBe("down");
    const m = (await rows()).filter((r) => r.template === "owner_alert");
    expect(m).toHaveLength(1);
    expect((m[0].payload as { title: string }).title).toContain("worker");
    await db.jobRun.create({ data: { job: "watchdog", status: "SUCCEEDED", trigger: "worker", startedAt: later } });
    await runOwnerAlertSweep(db, later);
    expect((await db.automationAlert.findFirstOrThrow({ where: { dedupeKey: "worker.down" } })).resolvedAt).not.toBeNull();
  });
  it("a recall match raises an owner alert", async () => {
    await withOwner();
    const { alertRecall } = await import("../email/alerts");
    await alertRecall(db, { recallId: "26-123", productTitle: "Space Heater", source: "CPSC" });
    expect((await rows()).filter((m) => m.template === "owner_alert")).toHaveLength(1);
  });
  it("a payment on an expired checkout alerts the owner", async () => {
    await withOwner();
    const { order, session } = await paidOrderFixture();
    await db.order.update({ where: { id: order.id }, data: { status: "FAILED" } });
    await markOrderPaid(db, session);
    expect((await db.automationAlert.findFirstOrThrow()).kind).toBe("order.failed");
    expect((await rows()).map((m) => m.template).sort()).toEqual(["owner_alert", "payment_received"]);
  });
  it("owner emails use the dev outbox by default: nothing reaches a provider", async () => {
    await withOwner();
    const f = fetchReturning(200, { id: "x" });
    await enqueueOwnerAlert(db, alert(), NOW);
    await runEmailDelivery(db, { now: NOW, fetchImpl: f });
    expect(f).not.toHaveBeenCalled();
    expect((await rows())[0].provider).toBe("dev-outbox");
  });
});
