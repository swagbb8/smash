import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { signCJBody, verifyCJSignature, handleCJMessage, registerCJWebhooks } from "../supplier/cj/webhook";
import { testCJCredentials } from "../supplier/cj/credentials";
import { CJClient } from "../supplier/cj/client";

const db = new PrismaClient();
const OPEN = "test-open-id";

beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "WebhookEvent","OrderEvent","SupplierOrder","OrderItem","Order","SupplierVariant","SupplierListing","Variant","Product","Category","SupplierReliability","Supplier" RESTART IDENTITY CASCADE`);
});

async function seedCJOrder() {
  const supplier = await db.supplier.create({ data: { code: "cj", name: "CJ", enabled: true } });
  const product = await db.product.create({ data: { slug: "p", title: "P", dedupeKey: "k", published: true } });
  const variant = await db.variant.create({ data: { productId: product.id, sku: "S1", optionLabel: "X", priceCents: 1000 } });
  const order = await db.order.create({ data: { number: "SM-W1", email: "a@b.co", status: "SUBMITTED_TO_SUPPLIER", subtotalCents: 1000, totalCents: 1000, shippingAddress: {}, items: { create: [{ variantId: variant.id, productId: product.id, quantity: 1, unitPriceCents: 1000 }] } } });
  const so = await db.supplierOrder.create({ data: { orderId: order.id, supplierId: supplier.id, idempotencyKey: "SM-W1:cj", status: "SUBMITTED", externalOrderId: "CJ-ORDER-1" } });
  return { order, so };
}

describe("CJ signature", () => {
  it("accepts a correct HMAC over the raw body and rejects tampering", () => {
    const body = JSON.stringify({ messageId: "m1", type: "LOGISTIC", params: { orderId: "x" } });
    const sign = signCJBody(body, OPEN);
    expect(verifyCJSignature(body, sign, OPEN)).toBe(true);
    expect(verifyCJSignature(body + " ", sign, OPEN)).toBe(false);
    expect(verifyCJSignature(body, sign, "wrong-open-id")).toBe(false);
    expect(verifyCJSignature(body, null, OPEN)).toBe(false);
    expect(verifyCJSignature(body, sign, undefined)).toBe(false);
  });
});

describe("CJ message handling", () => {
  it("applies a LOGISTIC tracking message once and ignores redelivery", async () => {
    const { order, so } = await seedCJOrder();
    const msg = { messageId: "dup-1", type: "LOGISTIC", messageType: "UPDATE", params: { orderId: "CJ-ORDER-1", trackingNumber: "TRK123", trackingProvider: "USPS", trackingStatus: 3, logisticsTrackEvents: "[{\"desc\":\"picked up\"}]" } };
    expect((await handleCJMessage(db, msg)).status).toBe("PROCESSED");
    expect((await handleCJMessage(db, msg)).status).toBe("DUPLICATE");
    const after = await db.supplierOrder.findUniqueOrThrow({ where: { id: so.id } });
    expect(after.trackingNumber).toBe("TRK123");
    expect(after.carrier).toBe("USPS");
    expect(after.status).toBe("SHIPPED");
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("SHIPPED");
    expect(await db.orderEvent.count({ where: { orderId: order.id, type: "TRACKING" } })).toBe(1);
  });

  it("ignores a message for an unknown order without failing", async () => {
    await seedCJOrder();
    const r = await handleCJMessage(db, { messageId: "u1", type: "ORDER", params: { cjOrderId: "NOPE", orderStatus: "UNSHIPPED" } });
    expect(r.status).toBe("IGNORED");
    expect((await db.webhookEvent.findUniqueOrThrow({ where: { source_messageId: { source: "cj", messageId: "u1" } } })).status).toBe("IGNORED");
  });

  it("marks stock messages for re-check without changing prices", async () => {
    const supplier = await db.supplier.create({ data: { code: "cj", name: "CJ", enabled: true } });
    const product = await db.product.create({ data: { slug: "q", title: "Q", dedupeKey: "q", published: true } });
    const listing = await db.supplierListing.create({ data: { supplierId: supplier.id, productId: product.id, externalId: "PID-9", status: "PUBLISHED", costCents: 500, lastCheckedAt: new Date() } });
    await handleCJMessage(db, { messageId: "s1", type: "STOCK", params: { pid: "PID-9" } });
    const l = await db.supplierListing.findUniqueOrThrow({ where: { id: listing.id } });
    expect(l.lastCheckedAt).toBeNull();
    expect(l.costCents).toBe(500);
  });
});

describe("CJ webhook registration", () => {
  it("refuses localhost and non-HTTPS callbacks before calling CJ", async () => {
    const client = new CJClient({ apiKey: "k", fetchImpl: (async () => { throw new Error("should not be called"); }) as never, sleep: async () => {} });
    await expect(registerCJWebhooks(client, "http://localhost:3000/api/webhooks/cj")).rejects.toThrow("HTTPS");
    await expect(registerCJWebhooks(client, "http://example.com/x")).rejects.toThrow("HTTPS");
  });

  it("sends ENABLE topics for product, stock, order and logistics", async () => {
    let body: Record<string, unknown> = {};
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      if (url.includes("getAccessToken")) return new Response(JSON.stringify({ code: 200, result: true, data: { accessToken: "A", refreshToken: "R", accessTokenExpiryDate: new Date(Date.now() + 1e9).toISOString() } }));
      body = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ code: 200, result: true, data: true }));
    }) as never;
    const client = new CJClient({ apiKey: "k", fetchImpl, sleep: async () => {} });
    expect(await registerCJWebhooks(client, "https://shop.example.com/api/webhooks/cj")).toBe(true);
    expect(Object.keys(body).sort()).toEqual(["logistics", "order", "product", "stock"]);
    expect(body.order).toEqual({ type: "ENABLE", callbackUrls: ["https://shop.example.com/api/webhooks/cj"] });
  });
});

describe("CJ credential test", () => {
  it("reports success when the token and a follow-up call succeed, and failure when rejected", async () => {
    const good = (async (url: string) => url.includes("getAccessToken")
      ? new Response(JSON.stringify({ code: 200, result: true, data: { accessToken: "A", refreshToken: "R", accessTokenExpiryDate: new Date(Date.now() + 1e9).toISOString() } }))
      : new Response(JSON.stringify({ code: 200, result: true, data: [] }))) as never;
    expect((await testCJCredentials("key", good)).ok).toBe(true);
    const bad = (async () => new Response(JSON.stringify({ code: 1600001, result: false, message: "invalid apiKey", data: null }), { status: 200 })) as never;
    const r = await testCJCredentials("nope", bad);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("invalid apiKey");
  });
});
