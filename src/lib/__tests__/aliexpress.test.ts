import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { AliExpressAdapter, aeSign, authoriseUrl, exchangeAuthCode } from "../supplier/aliexpress/adapter";
import { buildAdapterFor, saveCredentials, testConnection } from "../supplier/connections";
import { decryptJson } from "../security/secrets";
import { SupplierError } from "../supplier/types";
import { noSleep, scriptedFetch, type Call, type Reply } from "./fixtures/suppliers";

// Fixtures follow the response shapes in the ae_sdk type definitions (AliExpress Open Platform DS API).
const feedNames = { aliexpress_ds_feedname_get_response: { resp_result: { result: { current_record_count: 2, promos: { promo: [
  { promo_name: "DS bestseller", promo_desc: "", product_num: 3 },
  { promo_name: "DS new arrival", promo_desc: "", product_num: 1 },
] } } } } };

const feedPage = (products: unknown, finished: boolean) => ({ aliexpress_ds_recommend_feed_get_response: { resp_result: { result: {
  current_page_no: 1, total_page_no: finished ? 1 : 2, is_finished: finished, products,
} } } });

const productGet = (id: string, over: Record<string, unknown> = {}) => ({ aliexpress_ds_product_get_response: { rsp_code: "200", rsp_msg: "ok", result: {
  ae_item_base_info_dto: { product_id: Number(id), subject: `LED strip ${id}`, currency_code: "USD", product_status_type: "onSelling", detail: "<p>Bright <b>LED</b> strip&nbsp;5m</p><script>x()</script>" },
  ae_multimedia_info_dto: { image_urls: "https://ae01.alicdn.com/a.jpg;https://ae01.alicdn.com/b.jpg;http://insecure/c.jpg" },
  package_info_dto: { gross_weight: "0.250" },
  ae_item_properties: { ae_item_property: [{ attr_name: "Brand Name", attr_value: "NoEnName_Null" }, { attr_name: "Material", attr_value: "PVC" }] },
  ae_item_sku_info_dtos: { ae_item_sku_info_d_t_o: [
    { id: "12000001", sku_code: "RGB-5M", offer_sale_price: "6.49", sku_price: "9.99", currency_code: "USD", sku_available_stock: 120,
      ae_sku_property_dtos: { ae_sku_property_d_t_o: [{ sku_property_name: "Color", sku_property_value: "RGB" }, { sku_property_name: "Length", property_value_definition_name: "5m" }] } },
    { id: "12000002", offer_sale_price: "4.10", currency_code: "USD", sku_stock: true },
    { id: "12000003", offer_sale_price: "30.00", currency_code: "EUR", sku_available_stock: 5 },
  ] },
  ...over,
} } });

const byMethod = (handlers: Record<string, Reply | Reply[]>): Reply => (c: Call) => {
  const m = c.url.searchParams.get("method") ?? "";
  const h = handlers[m];
  if (!h) return { status: 200, body: { error_response: { code: "InvalidApi", msg: `no fixture for ${m}` } } };
  if (Array.isArray(h)) return (h.length > 1 ? h.shift()! : h[0]) as Reply;
  return typeof h === "function" ? h(c) : h;
};

const mk = (handlers: Record<string, Reply | Reply[]>) => scriptedFetch([["POST /sync", byMethod(handlers)], ["POST /rest", byMethod(handlers)]]);
const adapter = (fn: typeof fetch) => new AliExpressAdapter({ appKey: "500001", appSecret: "app-secret", accessToken: "TOKEN-1", fetchImpl: fn as never, sleep: noSleep, now: () => 1_700_000_000_000 });

describe("AliExpress DS adapter (fixtures from the Open Platform response format)", () => {
  it("signs requests with HMAC-SHA256 over the sorted parameters, path first for system calls", () => {
    const params = { timestamp: "1", app_key: "k", method: "aliexpress.ds.product.get", sign_method: "sha256" };
    const expected = createHmac("sha256", "s").update("app_keykmethodaliexpress.ds.product.getsign_methodsha256timestamp1").digest("hex").toUpperCase();
    expect(aeSign(params, "s")).toBe(expected);
    const rest = createHmac("sha256", "s").update("/auth/token/createapp_keykcodeXYZ").digest("hex").toUpperCase();
    expect(aeSign({ code: "XYZ", app_key: "k" }, "s", "/auth/token/create")).toBe(rest);
  });

  it("sends app key, session and a valid signature; the probe lists the feeds", async () => {
    const { fn, calls } = mk({ "aliexpress.ds.feedname.get": { body: feedNames } });
    const r = await adapter(fn).probeConnection();
    expect(r).toEqual({ ok: true, message: "AliExpress accepted the keys; 2 product feeds available" });
    const q = Object.fromEntries(calls[0].url.searchParams);
    expect(q).toMatchObject({ app_key: "500001", session: "TOKEN-1", sign_method: "sha256", timestamp: "1700000000000", method: "aliexpress.ds.feedname.get" });
    const { sign, ...rest } = q;
    expect(sign).toBe(aeSign(rest, "app-secret"));
  });

  it("walks every feed page by page with full details, categories from the feed, and a resumable cursor", async () => {
    const page1 = [{ product_id: 111, product_title: "Strip A", product_main_image_url: "https://ae01.alicdn.com/m1.jpg", second_level_category_name: "LED Strips", target_sale_price: "6.49", target_sale_price_currency: "USD" }];
    const page2 = { product: [{ product_id: 222, product_title: "Strip B", first_level_category_name: "Lights & Lighting", target_sale_price: "4.10", target_sale_price_currency: "USD" }] };
    const { fn } = mk({
      "aliexpress.ds.feedname.get": { body: feedNames },
      "aliexpress.ds.recommend.feed.get": [{ body: feedPage(page1, false) }, { body: feedPage(page2, true) }, { body: feedPage([], true) }],
      "aliexpress.ds.product.get": (c: Call) => ({ body: productGet(c.url.searchParams.get("product_id")!) }),
    });
    const a = adapter(fn);
    const p1 = await a.listCatalogPage(null, 50);
    expect(p1.items).toHaveLength(1);
    const d = p1.items[0];
    expect(d.externalId).toBe("111");
    expect(d.category).toBe("LED Strips");
    expect(d.brand).toBeUndefined(); // AliExpress writes "NoEnName_Null" for unbranded items
    expect(d.description).toBe("Bright LED strip 5m");
    expect(d.imageUrls).toEqual(["https://ae01.alicdn.com/a.jpg", "https://ae01.alicdn.com/b.jpg"]);
    expect(d.variants.map((v) => [v.externalVariantId, v.optionLabel, v.costCents, v.stock, v.weightGrams])).toEqual([
      ["111:12000001", "RGB / 5m", 649, 120, 250],
      ["111:12000002", "Standard", 410, 1, 250],
    ]); // the EUR-priced SKU is skipped, never converted
    expect(JSON.parse(p1.nextCursor!)).toEqual({ f: 0, p: 2 });
    const p2 = await a.listCatalogPage(p1.nextCursor, 50);
    expect(p2.items[0].category).toBe("Lights & Lighting");
    expect(JSON.parse(p2.nextCursor!)).toEqual({ f: 1, p: 1 });
    const p3 = await a.listCatalogPage(p2.nextCursor, 50);
    expect(p3).toMatchObject({ items: [], nextCursor: null });
  });

  it("marks an offline product out of stock and returns null for an unknown one", async () => {
    const { fn } = mk({ "aliexpress.ds.product.get": [
      { body: productGet("5", { ae_item_base_info_dto: { subject: "Gone", currency_code: "USD", product_status_type: "offline" } }) },
      { body: { aliexpress_ds_product_get_response: { rsp_code: "401", rsp_msg: "product not found" } } },
    ] });
    const a = adapter(fn);
    expect((await a.getProduct("5"))!.variants.every((v) => v.stock === 0)).toBe(true);
    expect(await a.getProduct("6")).toBeNull();
  });

  it("quotes shipping per item and keeps only methods that ship every item, summed", async () => {
    const quote = (rows: unknown) => ({ body: { aliexpress_logistics_buyer_freight_get_response: { result: { success: true, aeop_freight_calculate_result_for_buyer_dtolist: rows } } } });
    const { fn, calls } = mk({ "aliexpress.logistics.buyer.freight.get": [
      quote({ aeop_freight_calculate_result_for_buyer_d_t_o: [
        { service_name: "CAINIAO_STANDARD", estimated_delivery_time: "10-15", freight: { cent: "199", currency_code: "USD" } },
        { service_name: "AE_STD", estimated_delivery_time: "20", freight: { cent: "0", currency_code: "USD" } },
      ] }),
      quote([{ service_name: "CAINIAO_STANDARD", estimated_delivery_time: "12-18", freight: { cent: "250", currency_code: "USD" } }]),
    ] });
    const q = await adapter(fn).getFreight({ destinationCountry: "US", items: [{ externalVariantId: "111:12000001", quantity: 1 }, { externalVariantId: "222:9", quantity: 2 }] });
    expect(q).toEqual([{ method: "CAINIAO_STANDARD", costCents: 449, minDays: 12, maxDays: 18 }]);
    expect(JSON.parse(calls[1].url.searchParams.get("aeopFreightCalculateForBuyerDTO")!)).toEqual({ product_id: 222, product_num: 2, sku_id: "9", country_code: "US", price_currency: "USD" });
  });

  it("turns AliExpress errors into supplier errors: limits are retryable and stop a catalogue page, bad keys are not", async () => {
    const limit = { body: { error_response: { code: "ApiCallLimit", msg: "This ban will last for 1 more seconds", sub_code: "isv.call-limit" } } };
    const { fn } = mk({ "aliexpress.ds.feedname.get": { body: feedNames }, "aliexpress.ds.recommend.feed.get": { body: feedPage([{ product_id: 1, product_title: "X", target_sale_price: "1.00", target_sale_price_currency: "USD" }], true) }, "aliexpress.ds.product.get": limit });
    const e = (await adapter(fn).listCatalogPage(null, 10).catch((x) => x)) as SupplierError;
    expect(e).toBeInstanceOf(SupplierError);
    expect(e.retryable).toBe(true);
    const bad = mk({ "aliexpress.ds.feedname.get": { body: { error_response: { code: "IllegalAccessToken", msg: "The specified access token is invalid or expired" } } } });
    const p = await adapter(bad.fn).probeConnection();
    expect(p.ok).toBe(false);
    expect(p.message).toContain("rejected the credentials");
    expect(p.message).not.toContain("TOKEN-1");
  });

  it("never places, cancels or tracks orders until that is built and tested", async () => {
    const a = adapter(mk({}).fn);
    await expect(a.createOrder({} as never)).rejects.toThrow(/not switched on/);
    await expect(a.cancelOrder("1")).rejects.toBeInstanceOf(SupplierError);
  });

  it("swaps an authorisation code for a token through the signed system endpoint", async () => {
    const { fn, calls } = mk({ "": { body: {} } });
    const f2 = scriptedFetch([["POST /rest/auth/token/create", { body: { code: "0", access_token: "AT", refresh_token: "RT", expire_time: 1_800_000_000_000, refresh_token_valid_time: 1_900_000_000_000 } }]]);
    const t = await exchangeAuthCode({ appKey: "500001", appSecret: "app-secret", code: "CODE123", fetchImpl: f2.fn as never, sleep: noSleep, now: () => 5 });
    expect(t).toEqual({ accessToken: "AT", refreshToken: "RT", expiresAt: 1_800_000_000_000, refreshExpiresAt: 1_900_000_000_000 });
    const q = Object.fromEntries(f2.calls[0].url.searchParams);
    expect(q.session).toBeUndefined();
    expect(q.method).toBeUndefined();
    const { sign, ...rest } = q;
    expect(sign).toBe(aeSign(rest, "app-secret", "/auth/token/create"));
    expect(authoriseUrl("500001", "https://shop.example.com/admin/connections")).toBe("https://api-sg.aliexpress.com/oauth/authorize?response_type=code&force_auth=true&redirect_uri=https%3A%2F%2Fshop.example.com%2Fadmin%2Fconnections&client_id=500001");
    expect(calls).toHaveLength(0);
  });
});

describe("AliExpress connection: code swap and token storage", () => {
  const db = new PrismaClient();
  beforeAll(async () => { await db.$connect(); });
  afterAll(async () => { await db.$disconnect(); });
  beforeEach(async () => {
    await db.$executeRawUnsafe(`TRUNCATE "Supplier","AuditLog" RESTART IDENTITY CASCADE`);
  });

  it("swaps the pasted code once, stores the token encrypted, and the test passes", async () => {
    const { fn, calls } = scriptedFetch([
      ["POST /rest/auth/token/create", { body: { code: "0", access_token: "AT-9", refresh_token: "RT-9", expire_time: Date.now() + 30 * 86_400_000, refresh_token_valid_time: Date.now() + 60 * 86_400_000 } }],
      ["POST /sync", { body: feedNames }],
    ]);
    await saveCredentials(db, "aliexpress", { appKey: "500001", appSecret: "app-secret", authCode: "CODE-ABC" });
    const r = await testConnection(db, "aliexpress", fn as never);
    expect(r.ok).toBe(true);
    const row = await db.supplier.findUniqueOrThrow({ where: { code: "aliexpress" } });
    expect(row.encryptedCredentials).not.toContain("AT-9");
    const bundle = decryptJson(row.encryptedCredentials!);
    expect(bundle).toMatchObject({ accessToken: "AT-9", refreshToken: "RT-9", usedAuthCode: "CODE-ABC" });
    expect(calls.find((c) => c.url.pathname === "/sync")!.url.searchParams.get("session")).toBe("AT-9");
    // A second build reuses the stored token; the code is not swapped again.
    await buildAdapterFor(db, "aliexpress", fn as never);
    expect(calls.filter((c) => c.url.pathname.startsWith("/rest")).length).toBe(1);
  });
});
