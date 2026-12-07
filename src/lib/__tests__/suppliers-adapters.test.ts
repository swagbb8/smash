import { describe, expect, it } from "vitest";
import { HttpClient, HttpError, parseRetryAfter } from "../supplier/http";
import { PrintfulAdapter } from "../supplier/printful/adapter";
import { PrintifyAdapter } from "../supplier/printify/adapter";
import { BigBuyAdapter, parseDelay } from "../supplier/bigbuy/adapter";
import { SuplifulAdapter } from "../supplier/supliful/adapter";
import { SupplierError } from "../supplier/types";
import { bigbuy, noSleep, orderReq, printful, printify, scriptedFetch, supliful } from "./fixtures/suppliers";

const mk = (routes: Parameters<typeof scriptedFetch>[0]) => scriptedFetch(routes);

describe("shared HTTP client", () => {
  const client = (fn: typeof fetch, extra: Partial<ConstructorParameters<typeof HttpClient>[0]> = {}) =>
    new HttpClient({ supplier: "t", baseUrl: "https://api.example.com", headers: () => ({ Authorization: "Bearer SECRET-TOKEN" }), fetchImpl: fn as never, sleep: noSleep, random: () => 1, ...extra });

  it("retries 429 honouring Retry-After and 5xx with backoff, then succeeds", async () => {
    const { fn, calls } = mk([["GET /x", [{ status: 429, headers: { "retry-after": "2" }, body: {} }, { status: 503, body: {} }, { body: { ok: 1 } }]]]);
    const sleeps: number[] = [];
    const r = await client(fn, { sleep: async (ms) => { sleeps.push(ms); } }).get<{ ok: number }>("/x");
    expect(r.data.ok).toBe(1);
    expect(calls).toHaveLength(3);
    expect(sleeps[0]).toBe(2000);
    expect(sleeps[1]).toBeGreaterThan(0);
  });
  it("does not retry a POST after a 500 (it may have been processed) but does after 429", async () => {
    const a = mk([["POST /o", { status: 500, body: { message: "boom" } }]]);
    await expect(client(a.fn).post("/o", {})).rejects.toMatchObject({ retryable: true, status: 500 });
    expect(a.calls).toHaveLength(1);
    const b = mk([["POST /o", [{ status: 429, body: {} }, { body: { id: 1 } }]]]);
    expect((await client(b.fn).post<{ id: number }>("/o", {})).data.id).toBe(1);
    expect(b.calls).toHaveLength(2);
  });
  it("maps auth errors without leaking the token", async () => {
    const { fn } = mk([["GET /x", { status: 401, body: { error: { message: "bad token" } } }]]);
    const e = (await client(fn).get("/x").catch((x) => x)) as HttpError;
    expect(e.kind).toBe("auth");
    expect(e.retryable).toBe(false);
    expect(e.message).not.toContain("SECRET-TOKEN");
    expect(e.message).toContain("credentials rejected");
  });
  it("stops with a retryable error instead of sleeping when a rate window is exhausted", async () => {
    const { fn, calls } = mk([["GET /x", { body: {} }]]);
    let t = 0;
    const c = client(fn, { buckets: [{ match: "/x", max: 1, perMs: 3_600_000 }], now: () => t, maxWaitMs: 1000 });
    await c.get("/x");
    t += 10;
    await expect(c.get("/x")).rejects.toMatchObject({ retryable: true, kind: "rate_limit" });
    expect(calls).toHaveLength(1);
  });
  it("refuses a non-https base URL and parses Retry-After dates", () => {
    expect(() => new HttpClient({ supplier: "t", baseUrl: "http://x", headers: () => ({}) })).toThrow("https");
    expect(parseRetryAfter("3", 0)).toBe(3000);
    expect(parseRetryAfter(new Date(5000).toUTCString(), 0)).toBe(5000);
    expect(parseRetryAfter(null, 0)).toBeNull();
  });
});

describe("Printful adapter (fixtures from official docs)", () => {
  const routes = (): Parameters<typeof scriptedFetch>[0] => [
    ["GET /store/products/13", { body: printful.product13 }],
    ["GET /store/products/14", { body: printful.product14 }],
    ["GET /store/products/999", { status: 404, body: printful.notFound }],
    ["GET /store/products", (c) => ({ body: c.url.searchParams.get("offset") === "1" ? printful.list2 : printful.list })],
    ["GET /products/71", { body: printful.catalog71 }],
    ["GET /products/19", { body: printful.catalog19 }],
    ["POST /shipping/rates", { body: printful.rates }],
  ];
  const mkA = (r = routes(), extra: Record<string, unknown> = {}) => { const s = mk(r); return { s, a: new PrintfulAdapter({ token: "tok", fetchImpl: s.fn as never, sleep: noSleep, ...extra }) }; };

  it("probes the connection read-only and reports a rejected token honestly", async () => {
    const ok = mkA();
    expect((await ok.a.probeConnection()).ok).toBe(true);
    expect(ok.s.calls[0].method).toBe("GET");
    const bad = mkA([["GET /store/products", { status: 401, body: printful.unauthorized }]]);
    const r = await bad.a.probeConnection();
    expect(r.ok).toBe(false);
    expect(r.message).toContain("credentials rejected");
  });
  it("walks the catalogue page by page with a resumable offset cursor and costs variants from the catalogue", async () => {
    const { a, s } = mkA();
    const p1 = await a.listCatalogPage(null, 1);
    expect(p1.nextCursor).toBe("1");
    expect(p1.items[0]).toMatchObject({ externalId: "13", title: "Cotton Tee" });
    expect(p1.items[0].variants.map((v) => [v.externalVariantId, v.costCents, v.stock > 0])).toEqual([["10", 985, true], ["11", 985, false]]);
    expect(s.calls.some((c) => c.url.searchParams.get("limit") === "1")).toBe(true);
    const p2 = await a.listCatalogPage("1", 1);
    expect(p2.nextCursor).toBeNull();
    expect(p2.items[0].variants[0].costCents).toBe(610);
  });
  it("returns null for a missing product and quotes freight", async () => {
    const { a } = mkA();
    expect(await a.getProduct("999")).toBeNull();
    await a.getProduct("13");
    const q = await a.getFreight({ destinationCountry: "US", items: [{ externalVariantId: "10", quantity: 1 }] });
    expect(q[0]).toMatchObject({ method: "STANDARD", costCents: 499, maxDays: 7 });
  });
  it("creates a DRAFT by default, and never creates a duplicate when the order already exists", async () => {
    const created = mkA([...routes(), ["GET /orders/@", { status: 404, body: printful.notFound }], ["POST /orders", { body: printful.order }]]);
    const r = await created.a.createOrder({ ...orderReq, idempotencyKey: "ORD-1:printful" });
    expect(r).toMatchObject({ externalOrderId: "777", costCents: 1684, status: "SUBMITTED" });
    const post = created.s.calls.find((c) => c.method === "POST" && c.url.pathname === "/orders")!;
    expect(post.url.searchParams.get("confirm")).toBe("false");
    expect(post.body).toMatchObject({ external_id: "ORD-1:printful", items: [{ sync_variant_id: 10, quantity: 1 }], recipient: { country_code: "US", state_code: "IL" } });
    const replay = mkA([["GET /orders/@", { body: printful.order }], ["POST /orders", { body: printful.order }]]);
    await replay.a.createOrder(orderReq);
    expect(replay.s.calls.filter((c) => c.method === "POST")).toHaveLength(0);
    const auto = mkA([["GET /orders/@", { status: 404, body: printful.notFound }], ["POST /orders", { body: printful.order }]], { autoConfirm: true });
    await auto.a.createOrder(orderReq);
    expect(auto.s.calls.find((c) => c.method === "POST")!.url.searchParams.get("confirm")).toBe("true");
  });
  it("maps order status and shipments to tracking; cancel tolerates an already-missing order", async () => {
    const { a } = mkA([["GET /orders/777", { body: printful.shippedOrder }], ["DELETE /orders/1", { status: 404, body: printful.notFound }]]);
    expect(await a.getTracking("777")).toMatchObject({ status: "SHIPPED", trackingNumber: "TRK123", carrier: "FEDEX SmartPost" });
    await expect(a.cancelOrder("1")).resolves.toBeUndefined();
  });
});

describe("Printify adapter (fixtures from the official OpenAPI spec)", () => {
  const base = (): Parameters<typeof scriptedFetch>[0] => [
    ["GET /v1/shops.json", { body: printify.shops }],
    ["GET /v1/shops/5432/products.json", (c) => ({ body: c.url.searchParams.get("page") === "2" ? printify.products2 : printify.products1 })],
  ];
  const mkA = (r = base(), extra: Record<string, unknown> = {}) => { const s = mk(r); return { s, a: new PrintifyAdapter({ token: "tok", fetchImpl: s.fn as never, sleep: noSleep, ...extra }) }; };

  it("sends a User-Agent, auto-detects a single shop, pages with a cursor, and keeps cost in cents", async () => {
    const { a, s } = mkA();
    expect((await a.probeConnection()).message).toContain("My Shop");
    const p1 = await a.listCatalogPage(null, 50);
    expect(s.calls[0].headers["User-Agent"]).toBe("SMASH-Market/1.0");
    expect(p1.nextCursor).toBe("2");
    const hoodie = p1.items[0];
    expect(hoodie.variants).toHaveLength(2); // the disabled variant is dropped
    expect(hoodie.variants[0]).toMatchObject({ externalVariantId: "pA:101", costCents: 2100, weightGrams: 500 });
    expect(hoodie.variants[1].stock).toBe(0);
    expect(hoodie.imageUrls[0]).toBe("https://images.printify.com/a.jpg");
    expect(hoodie.description).toBe("Warm & soft");
    expect((await a.listCatalogPage("2", 50)).nextCursor).toBeNull();
  });
  it("refuses to guess between several shops", async () => {
    const { a } = mkA([["GET /v1/shops.json", { body: [...printify.shops, { id: 2, title: "Other", sales_channel: "x" }] }]]);
    await expect(a.listCatalogPage(null, 50)).rejects.toBeInstanceOf(SupplierError);
  });
  it("quotes shipping and creates an on-hold order; a 409 replay returns the existing id without a second order", async () => {
    const { a, s } = mkA([...base(), ["POST /v1/shops/5432/orders/shipping.json", { body: printify.shipping }],
      ["POST /v1/shops/5432/orders.json", [{ status: 200, body: printify.orderCreated }, { status: 409, body: printify.duplicate }]],
      ["GET /v1/shops/5432/orders/5a96", { body: printify.orderOnHold }]]);
    const q = await a.getFreight({ destinationCountry: "US", items: [{ externalVariantId: "pA:101", quantity: 1 }] });
    expect(q.find((x) => x.method === "1")!.costCents).toBe(499);
    const r1 = await a.createOrder({ ...orderReq, items: [{ externalVariantId: "pA:101", quantity: 2 }] });
    const r2 = await a.createOrder({ ...orderReq, items: [{ externalVariantId: "pA:101", quantity: 2 }] });
    expect(r1.externalOrderId).toBe(r2.externalOrderId);
    expect(r1.status).toBe("SUBMITTED");
    expect(s.calls.some((c) => c.url.pathname.endsWith("send_to_production.json"))).toBe(false); // nothing is charged
    const body = s.calls.find((c) => c.url.pathname.endsWith("/orders.json") && c.method === "POST")!.body as Record<string, unknown>;
    expect(body).toMatchObject({ external_id: "ORD-1:x", shipping_method: 1, line_items: [{ product_id: "pA", variant_id: 101, quantity: 2 }], address_to: { first_name: "Jane", last_name: "Q Public", country: "US" } });
  });
  it("sends to production only when auto-submit is on", async () => {
    const { a, s } = mkA([...base(), ["POST /v1/shops/5432/orders.json", { body: printify.orderCreated }], ["POST /v1/shops/5432/orders/5a96f649b2439217d070f507/send_to_production.json", { status: 202, body: { id: "x" } }], ["GET /v1/shops/5432/orders/5a96", { body: printify.orderOnHold }]], { autoSubmit: true });
    expect((await a.createOrder({ ...orderReq, items: [{ externalVariantId: "pA:101", quantity: 1 }] })).status).toBe("CONFIRMED");
    expect(s.calls.some((c) => c.url.pathname.endsWith("send_to_production.json"))).toBe(true);
  });
  it("rejects a malformed variant id and maps tracking including delivery", async () => {
    const { a } = mkA([...base(), ["GET /v1/shops/5432/orders/abc.json", { body: printify.orderFulfilled }]]);
    await expect(a.getFreight({ destinationCountry: "US", items: [{ externalVariantId: "bad", quantity: 1 }] })).rejects.toThrow("invalid Printify variant id");
    expect(await a.getTracking("abc")).toMatchObject({ status: "DELIVERED", trackingNumber: "9400", carrier: "usps" });
  });
});

describe("BigBuy adapter (fixtures from the official Swagger spec and guide)", () => {
  const routes = (): Parameters<typeof scriptedFetch>[0] => [
    ["GET /rest/user/auth/status.json", { body: { code: 200, message: "ok" } }],
    ["GET /rest/catalog/taxonomies.json", { body: bigbuy.taxonomies }],
    ["GET /rest/catalog/products.json", (c) => ({ body: c.url.searchParams.get("parentTaxonomy") === "2501" ? bigbuy.products2501 : bigbuy.products2609 })],
    ["GET /rest/catalog/productsvariations.json", (c) => ({ body: c.url.searchParams.get("parentTaxonomy") === "2501" ? bigbuy.variations2501 : [] })],
    ["GET /rest/catalog/productsinformation.json", (c) => ({ body: c.url.searchParams.get("parentTaxonomy") === "2501" ? bigbuy.info2501 : bigbuy.info2609 })],
    ["GET /rest/catalog/productsimages.json", (c) => ({ body: c.url.searchParams.get("parentTaxonomy") === "2501" ? bigbuy.images2501 : bigbuy.images2609 })],
    ["GET /rest/catalog/productsstockbyhandlingdays.json", (c) => ({ body: c.url.searchParams.get("parentTaxonomy") === "2501" ? bigbuy.stock2501 : bigbuy.stock2609 })],
    ["GET /rest/catalog/productsvariationsstockbyhandlingdays.json", (c) => ({ body: c.url.searchParams.get("parentTaxonomy") === "2501" ? bigbuy.varStock2501 : [] })],
  ];
  const mkA = (r = routes(), extra: Record<string, unknown> = {}) => { const s = mk(r); return { s, a: new BigBuyAdapter({ apiKey: "k", fxRate: 1.1, fetchImpl: s.fn as never, sleep: noSleep, ...extra }) }; };

  it("requires an explicit EUR to USD rate", () => {
    expect(() => new BigBuyAdapter({ apiKey: "k", fxRate: 0 })).toThrow("EUR");
  });
  it("walks first-level taxonomies with a resumable cursor, converts currency, sums stock, and uses variations", async () => {
    const { a } = mkA();
    const p1 = await a.listCatalogPage(null, 2);
    expect(p1.items.map((i) => i.title)).toEqual(["USB Hub", "Smart Plug"]); // inactive product (active=0) is not in this slice's result
    expect(p1.items[0]).toMatchObject({ category: "Electronics" });
    expect(p1.items[0].variants[0]).toMatchObject({ externalVariantId: "S1", costCents: 1100, stock: 10, weightGrams: 500 });
    expect(p1.items[0].imageUrls[0]).toBe("https://cdnbigbuy.com/1a.jpg");
    expect(p1.items[0].description).toBe("4 ports");
    expect(p1.items[1].variants.map((v) => [v.externalVariantId, v.costCents, v.stock])).toEqual([["S2-A", 2200, 7], ["S2-B", 2420, 0]]);
    expect(p1.nextCursor).toBe("2501:2");
    const p2 = await a.listCatalogPage(p1.nextCursor, 2);
    expect(p2.items).toHaveLength(0); // only the inactive product remains
    expect(p2.nextCursor).toBe("2609:0");
    const p3 = await a.listCatalogPage(p2.nextCursor, 2);
    expect(p3.items[0]).toMatchObject({ title: "Towel", category: "Home" });
    expect(p3.nextCursor).toBeNull();
  });
  it("stops cleanly (retryable) when the bulk-call hourly limit is exhausted so the importer can resume", async () => {
    const s = mk(routes());
    let t = 0;
    const a = new BigBuyAdapter({ apiKey: "k", fxRate: 1, fetchImpl: s.fn as never, sleep: noSleep, now: () => t });
    for (let i = 0; i < 10; i++) { t += 1500; await (a as unknown as { http: HttpClient }).http.get("/rest/catalog/productsimages.json"); }
    t += 1500;
    await expect((a as unknown as { http: HttpClient }).http.get("/rest/catalog/productsimages.json")).rejects.toMatchObject({ retryable: true, kind: "rate_limit" });
  });
  it("quotes shipping in USD with delivery days", async () => {
    const { a } = mkA([["POST /rest/shipping/orders.json", { body: bigbuy.shipping }]]);
    const q = await a.getFreight({ destinationCountry: "US", items: [{ externalVariantId: "S1", quantity: 1 }] });
    expect(q[0]).toMatchObject({ costCents: 660, minDays: 1, maxDays: 2 });
    expect(q[1]).toMatchObject({ costCents: 1320, minDays: 3, maxDays: 5 });
    expect(parseDelay("2-4 days")).toEqual({ min: 2, max: 4 });
    expect(parseDelay(undefined)).toBeUndefined();
  });
  it("checks the order but REFUSES to create it unless orders are explicitly allowed", async () => {
    const r = [["GET /rest/order/reference/", { status: 404, body: { code: 404, message: "x" } }] as [string, never], ["POST /rest/order/check.json", { body: bigbuy.check }] as [string, never], ["POST /rest/order/create.json", { status: 201, body: { order_id: 15012345 } }] as [string, never]];
    const off = mkA(r);
    await expect(off.a.createOrder({ ...orderReq, items: [{ externalVariantId: "S1", quantity: 1 }] })).rejects.toThrow("Allow BigBuy");
    expect(off.s.calls.some((c) => c.url.pathname === "/rest/order/create.json")).toBe(false);
    const on = mkA(r, { allowOrders: true });
    const res = await on.a.createOrder({ ...orderReq, items: [{ externalVariantId: "S1", quantity: 1 }] });
    expect(res).toMatchObject({ externalOrderId: "15012345", costCents: 2805 });
    expect(on.s.calls.find((c) => c.url.pathname === "/rest/order/create.json")!.body).toMatchObject({ order: { internalReference: "ORD-1:x", products: [{ reference: "S1", quantity: 1 }] } });
  });
  it("is idempotent via the order reference lookup, maps tracking, and cannot cancel", async () => {
    const ex = mkA([["GET /rest/order/reference/", { body: [{ id: 15012345 }] }]], { allowOrders: true });
    expect((await ex.a.createOrder(orderReq)).externalOrderId).toBe("15012345");
    expect(ex.s.calls.some((c) => c.method === "POST")).toBe(false);
    const t = mkA([["GET /rest/tracking/order/15012345.json", { body: bigbuy.tracking }]]);
    expect(await t.a.getTracking("15012345")).toMatchObject({ status: "DELIVERED", trackingNumber: "TR1", carrier: "GLS" });
    await expect(t.a.cancelOrder("1")).rejects.toThrow("no order cancellation");
  });
});

describe("Supliful adapter (fixtures from the official OpenAPI document)", () => {
  const routes = (): Parameters<typeof scriptedFetch>[0] => [
    ["GET /v1/me", { body: supliful.me }],
    ["GET /v1/products", (c) => ({ body: c.url.searchParams.get("cursor") === "c2" ? supliful.page2 : supliful.page1 })],
  ];
  const mkA = (r = routes(), extra: Record<string, unknown> = {}) => { const s = mk(r); return { s, a: new SuplifulAdapter({ apiKey: "key", fetchImpl: s.fn as never, sleep: noSleep, ...extra }) }; };

  it("probes with GET /v1/me and reports an invalid key from the RFC 9457 problem", async () => {
    expect((await mkA().a.probeConnection()).ok).toBe(true);
    const bad = await mkA([["GET /v1/me", { status: 401, body: supliful.problem401 }]]).a.probeConnection();
    expect(bad.ok).toBe(false);
    expect(bad.message).toContain("The API key is not valid");
  });
  it("walks the catalogue by the API's own cursor; discontinued items become out of stock; weight converts to grams", async () => {
    const { a } = mkA();
    const p1 = await a.listCatalogPage(null, 100);
    expect(p1.nextCursor).toBe("c2");
    expect(p1.items[0]).toMatchObject({ externalId: "prd_1", category: "Supplements" });
    expect(p1.items[0].variants[0]).toMatchObject({ costCents: 2950, stock: 999, weightGrams: 907 });
    const p2 = await a.listCatalogPage("c2", 100);
    expect(p2.nextCursor).toBeNull();
    expect(p2.items[0].variants[0].stock).toBe(0);
  });
  it("will not publish without a shipping estimate rather than underpricing", async () => {
    await expect(mkA().a.getFreight({ destinationCountry: "US", items: [] })).rejects.toThrow("shipping estimate");
    expect((await mkA(routes(), { shippingEstimateUsd: 6.5 }).a.getFreight({ destinationCountry: "US", items: [] }))[0].costCents).toBe(650);
  });
  it("refuses orders unless allowed; sends the idempotency key; test mode is passed through", async () => {
    await expect(mkA().a.createOrder(orderReq)).rejects.toThrow("Allow Supliful");
    const t = mkA([["POST /v1/orders", { status: 201, body: supliful.order }]], { testMode: true });
    const r = await t.a.createOrder({ ...orderReq, items: [{ externalVariantId: "prd_1", quantity: 1 }] });
    expect(r).toMatchObject({ externalOrderId: "ord_1", status: "SUBMITTED" });
    expect(t.s.calls[0].headers["idempotency-key"]).toBe("ORD-1:x");
    expect(t.s.calls[0].body).toMatchObject({ testMode: true, externalOrderId: "ORD-1:x", lines: [{ productId: "prd_1", quantity: 1 }], shippingAddress: { firstName: "Jane", countryCode: "US" } });
  });
  it("maps tracking, holds and the uncancelable window", async () => {
    const t = mkA([["GET /v1/orders/ord_1", [{ body: supliful.shipped }, { body: supliful.held }]], ["POST /v1/orders/ord_1/cancel", { status: 409, body: { title: "Order not cancelable", status: 409, detail: "window closed" } }]]);
    expect(await t.a.getTracking("ord_1")).toMatchObject({ status: "SHIPPED", trackingNumber: "1Z999" });
    expect((await t.a.getTracking("ord_1"))!.status).toBe("EXCEPTION");
    await expect(t.a.cancelOrder("ord_1")).rejects.toThrow("acceptance window");
  });
});
