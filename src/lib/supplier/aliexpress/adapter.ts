// AliExpress Dropshipping (DS) API adapter.
//
// Written from the AliExpress Open Platform request format as implemented by the open-source ae_sdk
// (github.com/moh3a/ae_sdk, v0.6.0), whose method names and response types follow openservice.aliexpress.com.
// Status: tested with recorded fixtures only. Nothing here has run against the live API yet.
//
// Request format
//   POST https://api-sg.aliexpress.com/sync           business methods ("aliexpress.ds.product.get", ...)
//   POST https://api-sg.aliexpress.com/rest/<path>     system methods ("/auth/token/create", "/auth/token/refresh")
//   All parameters go in the query string: app_key, sign_method=sha256, timestamp (ms), session (access token),
//   simplify=true, the method name for /sync calls, the business parameters, and sign.
//   sign = upper-case hex HMAC-SHA256 (key = app secret) of [path for /rest calls] + every parameter sorted by name
//   and concatenated as name+value.
//
// Catalogue
//   The DS API has no free-text product search. Products are listed through "feeds": aliexpress.ds.feedname.get
//   names the feeds available to the app, aliexpress.ds.recommend.feed.get pages through one feed, and
//   aliexpress.ds.product.get returns the full product (variants, stock, weight). listCatalogPage walks every feed.
//
// Orders
//   Order placement (aliexpress.ds.order.create) is deliberately NOT implemented: it would commit real money and
//   has not been tested. Orders for AliExpress items are placed by the owner in AliExpress until it is.
import { createHmac } from "node:crypto";
import { HttpClient, type FetchLike } from "../http";
import {
  SupplierError,
  type CatalogPage,
  type ConnectionProbe,
  type FreightQuote,
  type FreightRequest,
  type SupplierAdapter,
  type SupplierOrderRequest,
  type SupplierOrderResult,
  type SupplierProductDetail,
  type SupplierProductSummary,
  type SupplierTracking,
  type SupplierVariantDetail,
} from "../types";

export const AE_BASE_URL = "https://api-sg.aliexpress.com";
const CODE = "aliexpress";
const MAX_PAGE = 50;

type Json = Record<string, unknown>;

export interface AeCredentials {
  appKey: string;
  appSecret: string;
}

export interface AeClientOptions extends AeCredentials {
  accessToken?: string;
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: () => number;
}

export interface AliExpressOptions extends AeClientOptions {
  accessToken: string;
  /** Destination country used for prices, stock and shipping. Default US. */
  shipTo?: string;
  /** Feed names to walk. Default: every feed AliExpress lists for the app. */
  feeds?: string[];
}

/** Signature over the sorted parameters, per the AliExpress Open Platform signing rules (HMAC-SHA256). */
export function aeSign(params: Record<string, string>, secret: string, path = ""): string {
  const base = path + Object.keys(params).sort().map((k) => k + params[k]).join("");
  return createHmac("sha256", secret).update(base, "utf8").digest("hex").toUpperCase();
}

/** Accepts a plain array or AliExpress's wrapped form ({ item: [...] } or { item: {...} }). */
function arr<T = Json>(value: unknown, key: string): T[] {
  if (Array.isArray(value)) return value as T[];
  if (value && typeof value === "object") {
    const inner = (value as Json)[key];
    if (Array.isArray(inner)) return inner as T[];
    if (inner && typeof inner === "object") return [inner as T];
  }
  return [];
}

function aeError(e: Json): SupplierError {
  const parts = [e.code, e.sub_code, e.msg ?? e.message, e.sub_msg].filter((x) => x !== undefined && x !== null && x !== "").map(String);
  const text = parts.join(" ");
  if (/call.?limit|frequency|flow.?control|throttl|too many|exceed/i.test(text)) {
    return new SupplierError(`AliExpress rate limit reached (${text.slice(0, 160)}); the import continues on the next run`, CODE, true);
  }
  if (/token|session|signature|app.?key|appkey|unauthori[sz]ed|permission|forbidden|InsufficientISVPermissions/i.test(text)) {
    return new SupplierError(`AliExpress rejected the credentials: ${text.slice(0, 200)}`, CODE, false);
  }
  return new SupplierError(`AliExpress error: ${text.slice(0, 240) || "unknown"}`, CODE, /system|service.?unavailable|timeout|isp\.?/i.test(text));
}

/** Low-level signed caller, shared by the adapter and the token helpers. */
export class AeClient {
  private readonly http: HttpClient;
  private readonly now: () => number;

  constructor(private readonly o: AeClientOptions) {
    if (!o.appKey || !o.appSecret) throw new SupplierError("AliExpress App Key and App Secret are required", CODE, false);
    this.now = o.now ?? Date.now;
    this.http = new HttpClient({
      supplier: CODE,
      baseUrl: AE_BASE_URL,
      headers: () => ({}),
      fetchImpl: o.fetchImpl, sleep: o.sleep, now: o.now, random: o.random,
      // AliExpress does not publish a per-second limit for DS apps; one call per second stays well clear of it.
      buckets: [{ match: "", max: 1, perMs: 1000 }],
    });
  }

  async call(method: string, biz: Record<string, string | number | boolean | undefined> = {}, withSession = true): Promise<Json> {
    const isRest = method.startsWith("/");
    const params: Record<string, string> = {
      app_key: this.o.appKey,
      sign_method: "sha256",
      timestamp: String(this.now()),
      simplify: "true",
    };
    if (!isRest) params.method = method;
    if (withSession) {
      if (!this.o.accessToken) throw new SupplierError("AliExpress access token is missing: authorise your AliExpress account first", CODE, false);
      params.session = this.o.accessToken;
    }
    for (const [k, v] of Object.entries(biz)) if (v !== undefined && v !== null) params[k] = String(v);
    params.sign = aeSign(params, this.o.appSecret, isRest ? method : "");
    const r = await this.http.request<Json>("POST", isRest ? `/rest${method}` : "/sync", { query: params, idempotent: true });
    const data = (r.data ?? {}) as Json;
    if (data.error_response && typeof data.error_response === "object") throw aeError(data.error_response as Json);
    // System (/rest) calls report failures as a non-zero top-level code.
    if (isRest && data.code !== undefined && String(data.code) !== "0") throw aeError(data);
    return data;
  }
}

export interface AeToken {
  accessToken: string;
  refreshToken?: string;
  /** Epoch ms. */
  expiresAt?: number;
  refreshExpiresAt?: number;
}

function toToken(d: Json): AeToken {
  const accessToken = String(d.access_token ?? "");
  if (!accessToken) throw new SupplierError("AliExpress did not return an access token", CODE, false);
  const num = (v: unknown) => (Number(v) > 0 ? Number(v) : undefined);
  return {
    accessToken,
    refreshToken: d.refresh_token ? String(d.refresh_token) : undefined,
    expiresAt: num(d.expire_time),
    refreshExpiresAt: num(d.refresh_token_valid_time),
  };
}

/** Exchanges the one-time code from AliExpress's authorisation page for an access token. */
export async function exchangeAuthCode(o: AeClientOptions & { code: string }): Promise<AeToken> {
  return toToken(await new AeClient(o).call("/auth/token/create", { code: o.code }, false));
}

export async function refreshAccessToken(o: AeClientOptions & { refreshToken: string }): Promise<AeToken> {
  return toToken(await new AeClient(o).call("/auth/token/refresh", { refresh_token: o.refreshToken }, false));
}

/** The page where the owner approves the app; AliExpress then redirects to redirectUri with ?code=... */
export function authoriseUrl(appKey: string, redirectUri: string): string {
  const u = new URL(`${AE_BASE_URL}/oauth/authorize`);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("force_auth", "true");
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("client_id", appKey);
  return u.toString();
}

const money = (v: unknown): number | null => {
  const n = Number.parseFloat(String(v ?? ""));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : null;
};

function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/p>|<\/li>|<\/div>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim()
    .slice(0, 5000);
}

function parseDays(v: unknown): { minDays?: number; maxDays?: number } {
  const nums = String(v ?? "").match(/\d+/g)?.map(Number) ?? [];
  if (nums.length === 0) return {};
  return { minDays: Math.min(...nums), maxDays: Math.max(...nums) };
}

interface FeedProduct {
  product_id?: number | string;
  product_title?: string;
  product_main_image_url?: string;
  product_small_image_urls?: unknown;
  first_level_category_name?: string;
  second_level_category_name?: string;
  target_sale_price?: string;
  target_sale_price_currency?: string;
  sale_price?: string;
  sale_price_currency?: string;
}

interface CatalogCursor { f: number; p: number }

export class AliExpressAdapter implements SupplierAdapter {
  readonly code = CODE;
  readonly name = "AliExpress Dropshipping";
  /** Packaging depends on each AliExpress seller; neutral packaging is not guaranteed. */
  readonly supportsNeutralPackaging = false;
  private readonly client: AeClient;
  private feedCache: string[] | null = null;
  private readonly shipTo: string;

  constructor(private readonly o: AliExpressOptions) {
    if (!o.accessToken) throw new SupplierError("AliExpress access token is missing: authorise your AliExpress account first", CODE, false);
    this.client = new AeClient(o);
    this.shipTo = (o.shipTo ?? "US").toUpperCase();
  }

  async probeConnection(): Promise<ConnectionProbe> {
    try {
      const feeds = await this.feedNames(true);
      return { ok: true, message: `AliExpress accepted the keys; ${feeds.length} product feed${feeds.length === 1 ? "" : "s"} available` };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }

  private async feedNames(fresh = false): Promise<string[]> {
    if (this.o.feeds?.length) return this.o.feeds;
    if (this.feedCache && !fresh) return this.feedCache;
    const d = await this.client.call("aliexpress.ds.feedname.get", {});
    const r = (d.aliexpress_ds_feedname_get_response ?? {}) as Json;
    const res = ((r.resp_result as Json | undefined)?.result ?? r.result ?? {}) as Json;
    const names = arr<Json>(res.promos, "promo").map((p) => String(p.promo_name ?? "").trim()).filter(Boolean);
    this.feedCache = [...new Set(names)];
    return this.feedCache;
  }

  private async feedPage(feed: string, page: number, pageSize: number, categoryId?: string) {
    const d = await this.client.call("aliexpress.ds.recommend.feed.get", {
      feed_name: feed,
      page_no: page,
      page_size: Math.min(MAX_PAGE, Math.max(1, pageSize)),
      country: this.shipTo,
      target_currency: "USD",
      target_language: "EN",
      category_id: categoryId,
    });
    const r = (d.aliexpress_ds_recommend_feed_get_response ?? {}) as Json;
    const res = ((r.resp_result as Json | undefined)?.result ?? r.result ?? {}) as Json;
    const products = arr<FeedProduct>(res.products, "product").filter((p) => p.product_id);
    const totalPages = Number(res.total_page_no) || undefined;
    const finished = res.is_finished === true || String(res.is_finished) === "true" || products.length === 0
      || (totalPages !== undefined && page >= totalPages);
    const total = Number(res.total_record_count) > 0 ? Number(res.total_record_count) : null;
    return { products, finished, total };
  }

  private summary(p: FeedProduct): SupplierProductSummary | null {
    const currency = p.target_sale_price_currency ?? p.sale_price_currency ?? "USD";
    const price = money(currency === "USD" ? (p.target_sale_price ?? p.sale_price) : undefined);
    const imgs = [p.product_main_image_url, ...arr<string>(p.product_small_image_urls, "string")]
      .filter((u): u is string => typeof u === "string" && u.startsWith("https://"));
    if (!p.product_title || price === null) return null;
    return {
      externalId: String(p.product_id),
      title: p.product_title,
      imageUrls: [...new Set(imgs)],
      category: p.second_level_category_name || p.first_level_category_name || undefined,
      sellPriceCents: price,
    };
  }

  async searchProducts(q: { keyword?: string; categoryId?: string; page: number; pageSize: number }): Promise<SupplierProductSummary[]> {
    // No keyword search exists in the DS API: page through the first feed, filtering by keyword locally.
    const [feed] = await this.feedNames();
    if (!feed) return [];
    const { products } = await this.feedPage(feed, q.page, q.pageSize, q.categoryId);
    const kw = q.keyword?.trim().toLowerCase();
    return products
      .map((p) => this.summary(p))
      .filter((s): s is SupplierProductSummary => !!s && (!kw || s.title.toLowerCase().includes(kw)));
  }

  async getProduct(externalId: string): Promise<SupplierProductDetail | null> {
    const d = await this.client.call("aliexpress.ds.product.get", {
      product_id: externalId,
      ship_to_country: this.shipTo,
      target_currency: "USD",
      target_language: "EN",
    });
    const r = (d.aliexpress_ds_product_get_response ?? {}) as Json;
    const res = r.result as Json | undefined;
    if (!res) return null;
    const base = (res.ae_item_base_info_dto ?? {}) as Json;
    const title = String(base.subject ?? "").trim();
    if (!title) return null;
    const onSale = !base.product_status_type || base.product_status_type === "onSelling";
    const images = String((res.ae_multimedia_info_dto as Json | undefined)?.image_urls ?? "")
      .split(";").map((s) => s.trim()).filter((u) => u.startsWith("https://"));
    const pkg = (res.package_info_dto ?? {}) as Json;
    const kg = Number.parseFloat(String(pkg.gross_weight ?? ""));
    const weightGrams = Number.isFinite(kg) && kg > 0 ? Math.round(kg * 1000) : undefined;
    const props = arr<Json>(res.ae_item_properties, "ae_item_property");
    const brandProp = props.find((p) => /^brand( name)?$/i.test(String(p.attr_name ?? "")));
    const brand = brandProp && !/^(none|no ?brand|other|oem|unbranded|generic|noenname_null)$/i.test(String(brandProp.attr_value ?? "").trim())
      ? String(brandProp.attr_value).trim() : undefined;

    const variants: SupplierVariantDetail[] = [];
    for (const s of arr<Json>(res.ae_item_sku_info_dtos, "ae_item_sku_info_d_t_o")) {
      const currency = String(s.currency_code ?? base.currency_code ?? "USD");
      if (currency !== "USD") continue; // never convert currencies by guesswork
      const cost = money(s.offer_sale_price) ?? money(s.sku_price);
      const skuId = s.id ?? s.sku_id;
      if (cost === null || skuId === undefined || skuId === null) continue;
      const counted = [s.sku_available_stock, s.s_k_u_available_stock, s.ipm_sku_stock].map(Number).find((n) => Number.isFinite(n));
      // Only a boolean "in stock" flag: count it as 1 so the item is sellable but never over-promised.
      const stock = counted !== undefined ? Math.max(0, counted) : s.sku_stock === true || s.sku_stock === "true" ? 1 : 0;
      const label = arr<Json>(s.ae_sku_property_dtos ?? s.aeop_s_k_u_propertys, "ae_sku_property_d_t_o")
        .map((p) => String(p.property_value_definition_name || p.sku_property_value || "").trim())
        .filter(Boolean).join(" / ");
      variants.push({
        externalVariantId: `${externalId}:${skuId}`,
        sku: s.sku_code ? String(s.sku_code) : undefined,
        optionLabel: label || "Standard",
        costCents: cost,
        stock: onSale ? stock : 0,
        weightGrams,
      });
    }
    if (variants.length === 0) return null;
    return {
      externalId,
      title,
      description: htmlToText(String(base.detail ?? base.mobile_detail ?? "")),
      imageUrls: [...new Set(images)],
      brand,
      sellPriceCents: Math.min(...variants.map((v) => v.costCents)),
      variants,
    };
  }

  async listCatalogPage(cursor: string | null, pageSize: number): Promise<CatalogPage> {
    const feeds = await this.feedNames();
    let c: CatalogCursor = { f: 0, p: 1 };
    if (cursor) {
      try { c = JSON.parse(cursor) as CatalogCursor; } catch { c = { f: 0, p: 1 }; }
    }
    if (!(c.f >= 0) || c.f >= feeds.length) return { items: [], nextCursor: null };
    const { products, finished, total } = await this.feedPage(feeds[c.f], c.p, pageSize);
    const items: SupplierProductDetail[] = [];
    for (const fp of products) {
      const s = this.summary(fp);
      if (!s) continue;
      try {
        const detail = await this.getProduct(s.externalId);
        if (detail) items.push({ ...detail, category: detail.category ?? s.category, imageUrls: detail.imageUrls.length ? detail.imageUrls : s.imageUrls });
      } catch (e) {
        // A rate limit stops the page so the stored cursor retries it next run; a single bad product is skipped.
        if (e instanceof SupplierError && e.retryable) throw e;
      }
    }
    const next: CatalogCursor | null = finished ? (c.f + 1 < feeds.length ? { f: c.f + 1, p: 1 } : null) : { f: c.f, p: c.p + 1 };
    return { items, nextCursor: next ? JSON.stringify(next) : null, total: feeds.length === 1 ? total : null };
  }

  async getFreight(req: FreightRequest): Promise<FreightQuote[]> {
    const country = (req.destinationCountry || this.shipTo).toUpperCase();
    let combined: Map<string, FreightQuote> | null = null;
    for (const item of req.items) {
      const [productId, skuId] = item.externalVariantId.split(":");
      if (!productId || !skuId) throw new SupplierError(`not an AliExpress variant id: ${item.externalVariantId}`, CODE, false);
      const d = await this.client.call("aliexpress.logistics.buyer.freight.get", {
        aeopFreightCalculateForBuyerDTO: JSON.stringify({
          product_id: Number(productId), product_num: item.quantity, sku_id: skuId, country_code: country, price_currency: "USD",
        }),
      });
      const result = (((d.aliexpress_logistics_buyer_freight_get_response ?? {}) as Json).result ?? {}) as Json;
      if (result.success === false || String(result.success) === "false") {
        throw new SupplierError(`AliExpress shipping quote failed: ${String(result.error_desc ?? "no reason given").slice(0, 200)}`, CODE, false);
      }
      const options = new Map<string, FreightQuote>();
      for (const o of arr<Json>(result.aeop_freight_calculate_result_for_buyer_dtolist, "aeop_freight_calculate_result_for_buyer_d_t_o")) {
        const f = (o.freight ?? {}) as Json;
        if (String(f.currency_code ?? "USD") !== "USD") continue;
        const cents = f.cent !== undefined && f.cent !== "" ? Math.round(Number(f.cent)) : money(f.amount) ?? NaN;
        if (!Number.isFinite(cents) || cents < 0) continue;
        const method = String(o.service_name ?? o.shipping_method ?? "").trim();
        if (!method) continue;
        options.set(method, { method, costCents: cents, ...parseDays(o.estimated_delivery_time) });
      }
      if (combined === null) combined = options;
      else {
        const merged = new Map<string, FreightQuote>();
        for (const [m, q] of combined) {
          const add = options.get(m);
          if (!add) continue; // a method must ship every item in the order
          merged.set(m, {
            method: m,
            costCents: q.costCents + add.costCents,
            minDays: q.minDays !== undefined && add.minDays !== undefined ? Math.max(q.minDays, add.minDays) : undefined,
            maxDays: q.maxDays !== undefined && add.maxDays !== undefined ? Math.max(q.maxDays, add.maxDays) : undefined,
          });
        }
        combined = merged;
      }
    }
    return [...(combined ?? new Map()).values()].sort((a, b) => a.costCents - b.costCents);
  }

  async createOrder(_req: SupplierOrderRequest): Promise<SupplierOrderResult> {
    throw new SupplierError("Placing AliExpress orders from SMASH is not switched on. Place this order in your AliExpress account.", CODE, false);
  }

  async getTracking(_externalOrderId: string): Promise<SupplierTracking | null> {
    throw new SupplierError("AliExpress tracking is not connected yet; check the order in AliExpress", CODE, false);
  }

  async cancelOrder(_externalOrderId: string): Promise<void> {
    throw new SupplierError("Cancel AliExpress orders in your AliExpress account", CODE, false);
  }
}
