import type {
  CatalogPage, ConnectionProbe, FreightQuote, FreightRequest, SupplierAdapter, SupplierOrderRequest, SupplierOrderResult,
  SupplierProductDetail, SupplierProductSummary, SupplierTracking, SupplierVariantDetail,
} from "../types";
import { SupplierError } from "../types";
import { HttpClient, HttpError, type FetchLike } from "../http";

// Printify adapter (REST API v1, https://api.printify.com/v1).
// Implemented against the official OpenAPI spec (https://developers.printify.com/openapi.json) and the documentation page,
// with recorded fixtures transcribed from them. NOT yet exercised against the live API (no credentials available).
//
// What is sellable: the products in the owner's Printify SHOP (GET /v1/shops/{shop_id}/products.json). Costs are integer
// cents. An order is created on hold; it is sent to production (charging the merchant) only if autoSubmit is on.
// externalVariantId is "<productId>:<variantId>" because an order line needs both.

export const PRINTIFY_BASE_URL = "https://api.printify.com";
const PAGE_MAX = 50; // documented maximum for the products list

export interface PrintifyOptions {
  token: string;
  shopId?: string;            // optional: if blank, the only shop on the account is used
  autoSubmit?: boolean;       // false (default): order stays "on-hold" until approved in Printify
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: () => number;
}

interface Page<T> { current_page: number; last_page: number; total: number; data: T[] }
interface PfyVariant { id: number; sku?: string; cost: number; price: number; title: string; grams?: number; is_enabled?: boolean; is_available?: boolean }
interface PfyProduct {
  id: string; title: string; description?: string; tags?: string[]; variants: PfyVariant[];
  images?: { src: string; variant_ids?: number[]; is_default?: boolean }[];
  visible?: boolean; is_locked?: boolean; blueprint_id?: number; print_provider_id?: number;
  safety_information?: string;
}
interface PfyOrder {
  id: string; status: string; total_price?: number; total_shipping?: number;
  shipments?: { carrier?: string; number?: string; url?: string; delivered_at?: string | null }[];
  line_items?: { status?: string; status_details?: string }[];
  fulfilled_at?: string; created_at?: string;
}

export interface PfyBlueprint { id: number; title: string; brand?: string; model?: string; description?: string }
export interface PfyCatalogVariant { id: number; title: string; options?: { color?: string; size?: string }; placeholders?: { position: string; width: number; height: number }[] }
export interface PfyCreateProduct {
  title: string; description: string; tags: string[]; blueprint_id: number; print_provider_id: number;
  variants: { id: number; price: number; is_enabled: boolean }[];
  print_areas: { variant_ids: number[]; placeholders: { position: string; images: { id: string; x: number; y: number; scale: number; angle: number }[] }[] }[];
}

/** Used only for catalogue freight estimates when no customer address is known (owner is in Illinois). */
export const ESTIMATE_REGION_US = "IL";

/** Printify's documented shipping methods: 1 standard, 2 priority, 3 Printify Express, 4 economy. Never silently downgrades. */
export function printifyShippingMethod(method: string): number {
  const m = method.trim().toLowerCase();
  const map: Record<string, number> = { "1": 1, standard: 1, "2": 2, priority: 2, express: 2, "3": 3, "printify express": 3, "4": 4, economy: 4 };
  const v = map[m];
  if (!v) throw new SupplierError(`Printify has no shipping method "${method}"`, "printify", false);
  return v;
}

export class PrintifyAdapter implements SupplierAdapter {
  readonly code = "printify";
  readonly name = "Printify";
  readonly supportsNeutralPackaging = true; // plain packaging with no Printify branding is documented for standard orders; confirm per print provider
  private readonly http: HttpClient;
  private readonly autoSubmit: boolean;
  private shopId: string | undefined;
  private readonly detailCache = new Map<string, SupplierProductDetail>();
  private readonly productMeta = new Map<string, { blueprintId?: number; providerId?: number }>();

  constructor(private readonly o: PrintifyOptions) {
    if (!o.token) throw new SupplierError("Printify token is required", "printify", false);
    this.autoSubmit = !!o.autoSubmit;
    this.shopId = o.shopId || undefined;
    this.http = new HttpClient({
      supplier: "printify",
      baseUrl: PRINTIFY_BASE_URL,
      // The API requires a User-Agent on every request.
      headers: () => ({ Authorization: `Bearer ${o.token}`, "User-Agent": "SMASH-Market/1.0" }),
      fetchImpl: o.fetchImpl, sleep: o.sleep, now: o.now, random: o.random,
      // Documented: 600 requests/minute global; catalog endpoints 100/minute on top of that.
      buckets: [
        { match: "", max: 550, perMs: 60_000 },
        { match: "/v1/catalog", max: 90, perMs: 60_000 },
      ],
    });
  }

  private async shop(): Promise<string> {
    if (this.shopId) return this.shopId;
    const r = await this.http.get<{ id: number; title: string; sales_channel: string }[]>("/v1/shops.json");
    if (!Array.isArray(r.data) || r.data.length === 0) throw new SupplierError("no Printify shop found on this account; create one in Printify first", "printify", false);
    if (r.data.length > 1) throw new SupplierError("this Printify account has several shops; enter the Shop ID in the connection settings", "printify", false);
    this.shopId = String(r.data[0].id);
    return this.shopId;
  }

  async probeConnection(): Promise<ConnectionProbe> {
    try {
      const r = await this.http.get<{ id: number; title: string }[]>("/v1/shops.json");
      if (!Array.isArray(r.data)) return { ok: false, message: "unexpected response from Printify" };
      const picked = this.shopId ? r.data.find((s) => String(s.id) === this.shopId) : r.data.length === 1 ? r.data[0] : undefined;
      if (this.shopId && !picked) return { ok: false, message: `token works, but shop ${this.shopId} was not found on this account` };
      if (!picked) return { ok: r.data.length > 0, message: r.data.length === 0 ? "token works but the account has no shops" : `token works; ${r.data.length} shops found, enter a Shop ID` };
      return { ok: true, message: `Printify accepted the token; shop "${picked.title}"` };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }

  private toDetail(p: PfyProduct): SupplierProductDetail | null {
    if (p.visible === false) return null;
    const variants: SupplierVariantDetail[] = [];
    for (const v of p.variants ?? []) {
      if (!v.is_enabled || v.cost <= 0) continue;
      variants.push({
        externalVariantId: `${p.id}:${v.id}`,
        sku: v.sku,
        optionLabel: v.title,
        costCents: v.cost,
        stock: v.is_available === false ? 0 : 999, // Printify reports availability, not quantity
        weightGrams: v.grams,
      });
    }
    if (variants.length === 0) return null;
    const imgs = [...(p.images ?? [])].sort((a, b) => Number(!!b.is_default) - Number(!!a.is_default)).map((i) => i.src).filter((u) => u.startsWith("https://"));
    const prices = (p.variants ?? []).filter((v) => v.is_enabled && v.price > 0).map((v) => v.price);
    const d: SupplierProductDetail = {
      externalId: p.id,
      title: p.title,
      description: stripHtml(p.description ?? ""),
      imageUrls: [...new Set(imgs)],
      category: p.tags?.[0],
      sellPriceCents: prices.length ? Math.min(...prices) : Math.min(...variants.map((v) => v.costCents)),
      variants,
    };
    this.detailCache.set(d.externalId, d);
    this.productMeta.set(p.id, { blueprintId: p.blueprint_id, providerId: p.print_provider_id });
    return d;
  }

  /** The cursor is the 1-based page number. */
  async listCatalogPage(cursor: string | null, pageSize: number): Promise<CatalogPage> {
    const page = cursor ? Number(cursor) : 1;
    if (!Number.isInteger(page) || page < 1) throw new SupplierError("invalid Printify cursor", "printify", false);
    const shop = await this.shop();
    const r = await this.http.get<Page<PfyProduct>>(`/v1/shops/${shop}/products.json`, { query: { page, limit: Math.min(Math.max(1, pageSize), PAGE_MAX) } });
    const items = (r.data.data ?? []).map((p) => this.toDetail(p)).filter((d): d is SupplierProductDetail => !!d);
    const last = r.data.last_page ?? page;
    return { items, nextCursor: page >= last || (r.data.data ?? []).length === 0 ? null : String(page + 1) };
  }

  async searchProducts(q: { keyword?: string; page: number; pageSize: number }): Promise<SupplierProductSummary[]> {
    const p = await this.listCatalogPage(String(q.page), q.pageSize);
    return p.items.filter((x) => !q.keyword || x.title.toLowerCase().includes(q.keyword.toLowerCase()));
  }

  async getProduct(externalId: string): Promise<SupplierProductDetail | null> {
    const shop = await this.shop();
    try {
      const r = await this.http.get<PfyProduct>(`/v1/shops/${shop}/products/${encodeURIComponent(externalId)}.json`);
      return this.toDetail(r.data);
    } catch (e) {
      if (e instanceof HttpError && e.kind === "not_found") return null;
      throw e;
    }
  }

  private static parseVariantId(id: string): { productId: string; variantId: number } {
    const [productId, v] = id.split(":");
    const variantId = Number(v);
    if (!productId || !Number.isInteger(variantId)) throw new SupplierError(`invalid Printify variant id "${id}"`, "printify", false);
    return { productId, variantId };
  }

  async getFreight(req: FreightRequest): Promise<FreightQuote[]> {
    const shop = await this.shop();
    const r = await this.http.post<{ standard?: number; express?: number; priority?: number; printify_express?: number; economy?: number }>(
      `/v1/shops/${shop}/orders/shipping.json`,
      {
        line_items: req.items.map((i) => {
          const { productId, variantId } = PrintifyAdapter.parseVariantId(i.externalVariantId);
          return { product_id: productId, variant_id: variantId, quantity: i.quantity };
        }),
        // The customer's region when known; otherwise a catalogue estimate for the owner's home state.
        address_to: {
          country: req.destinationCountry,
          region: req.destinationRegion ?? (req.destinationCountry === "US" ? ESTIMATE_REGION_US : undefined),
          zip: req.destinationZip,
        },
      },
      { idempotent: true },
    );
    const out: FreightQuote[] = [];
    if (typeof r.data.standard === "number") out.push({ method: "1", costCents: r.data.standard });
    if (typeof r.data.priority === "number") out.push({ method: "2", costCents: r.data.priority });
    if (typeof r.data.economy === "number") out.push({ method: "4", costCents: r.data.economy });
    return out; // delivery-day estimates are not part of this endpoint
  }

  async createOrder(req: SupplierOrderRequest): Promise<SupplierOrderResult> {
    const shop = await this.shop();
    const s = req.shipping;
    const [first, ...rest] = s.customerName.trim().split(/\s+/);
    const body = {
      external_id: req.idempotencyKey,
      label: req.orderNumber,
      line_items: req.items.map((i) => {
        const { productId, variantId } = PrintifyAdapter.parseVariantId(i.externalVariantId);
        return { product_id: productId, variant_id: variantId, quantity: i.quantity };
      }),
      shipping_method: printifyShippingMethod(req.shippingMethod),
      send_shipping_notification: false,
      address_to: {
        first_name: first || "Customer", last_name: rest.join(" ") || "-", phone: s.phone, country: s.countryCode,
        region: s.province, address1: s.address, city: s.city, zip: s.zip,
      },
    };
    let id: string;
    // A duplicate external_id answers 409 with the existing order id (documented), which makes retries idempotent.
    const r = await this.http.post<{ id?: string; order?: { id: string } }>(`/v1/shops/${shop}/orders.json`, body, { acceptStatus: [409] });
    id = r.status === 409 ? (r.data.order?.id ?? "") : (r.data.id ?? "");
    if (!id) throw new SupplierError("Printify did not return an order id", "printify", false);
    if (this.autoSubmit) {
      const cur = await this.fetchOrder(shop, id);
      if (cur.status === "on-hold" || cur.status === "pending") {
        await this.http.post(`/v1/shops/${shop}/orders/${id}/send_to_production.json`, undefined, { idempotent: true });
      }
    }
    const o = await this.fetchOrder(shop, id);
    return { externalOrderId: id, costCents: (o.total_price ?? 0) + (o.total_shipping ?? 0), status: this.autoSubmit ? "CONFIRMED" : "SUBMITTED" };
  }

  private async fetchOrder(shop: string, id: string): Promise<PfyOrder> {
    return (await this.http.get<PfyOrder>(`/v1/shops/${shop}/orders/${id}.json`)).data;
  }

  async getTracking(externalOrderId: string): Promise<SupplierTracking | null> {
    const shop = await this.shop();
    let o: PfyOrder;
    try { o = await this.fetchOrder(shop, externalOrderId); } catch (e) {
      if (e instanceof HttpError && e.kind === "not_found") return null;
      throw e;
    }
    return mapPrintifyStatus(o);
  }

  // --- Product creation for SMASH Originals (documented Catalog, Uploads and Products endpoints) ---

  async catalogBlueprints(): Promise<PfyBlueprint[]> {
    return (await this.http.get<PfyBlueprint[]>("/v1/catalog/blueprints.json")).data ?? [];
  }

  async catalogProviders(blueprintId: number): Promise<{ id: number; title: string }[]> {
    return (await this.http.get<{ id: number; title: string }[]>(`/v1/catalog/blueprints/${blueprintId}/print_providers.json`)).data ?? [];
  }

  async catalogProvider(providerId: number): Promise<{ id: number; title: string; location?: { country?: string; region?: string } }> {
    return (await this.http.get<{ id: number; title: string; location?: { country?: string; region?: string } }>(`/v1/catalog/print_providers/${providerId}.json`)).data;
  }

  async catalogVariants(blueprintId: number, providerId: number): Promise<PfyCatalogVariant[]> {
    const r = await this.http.get<{ variants: PfyCatalogVariant[] }>(`/v1/catalog/blueprints/${blueprintId}/print_providers/${providerId}/variants.json`, { query: { "show-out-of-stock": 0 } });
    return r.data.variants ?? [];
  }

  /** Cheapest documented first-item shipping to the US for these variants, in cents (null when not offered). */
  async catalogUsShippingCents(blueprintId: number, providerId: number): Promise<number | null> {
    const r = await this.http.get<{ profiles?: { variant_ids: number[]; first_item: { cost: number }; countries: string[] }[] }>(`/v1/catalog/blueprints/${blueprintId}/print_providers/${providerId}/shipping.json`);
    const us = (r.data.profiles ?? []).filter((p) => p.countries?.includes("US") || p.countries?.includes("REST_OF_THE_WORLD"));
    return us.length ? Math.min(...us.map((p) => p.first_item.cost)) : null;
  }

  /** Uploads artwork to the Printify media library (base64 contents, so no public URL is needed). */
  async uploadImage(fileName: string, png: Buffer): Promise<{ id: string; width: number; height: number }> {
    const r = await this.http.post<{ id: string; width: number; height: number }>("/v1/uploads/images.json", { file_name: fileName, contents: png.toString("base64") });
    return r.data;
  }

  async createShopProduct(body: PfyCreateProduct): Promise<{ id: string }> {
    const shop = await this.shop();
    return (await this.http.post<{ id: string }>(`/v1/shops/${shop}/products.json`, body)).data;
  }

  /** Shop products carrying a tag (used to find a product created just before an interruption). */
  async findShopProductByTag(tag: string): Promise<string | null> {
    const shop = await this.shop();
    for (let page = 1; page <= 20; page++) {
      const r = await this.http.get<Page<PfyProduct>>(`/v1/shops/${shop}/products.json`, { query: { page, limit: PAGE_MAX } });
      const hit = (r.data.data ?? []).find((p) => p.tags?.includes(tag));
      if (hit) return hit.id;
      if (page >= (r.data.last_page ?? page)) break;
    }
    return null;
  }

  /** Custom-storefront publishing: start publishing, then report the storefront's own id and address back. */
  async publishProduct(productId: string): Promise<void> {
    const shop = await this.shop();
    await this.http.post(`/v1/shops/${shop}/products/${productId}/publish.json`, { title: true, description: true, images: true, variants: true, tags: true, keyFeatures: true, shipping_template: true }, { idempotent: true });
  }

  async publishingSucceeded(productId: string, external: { id: string; handle: string }): Promise<void> {
    const shop = await this.shop();
    await this.http.post(`/v1/shops/${shop}/products/${productId}/publishing_succeeded.json`, { external }, { idempotent: true });
  }

  async cancelOrder(externalOrderId: string): Promise<void> {
    const shop = await this.shop();
    try {
      await this.http.post(`/v1/shops/${shop}/orders/${externalOrderId}/cancel.json`, undefined, { idempotent: true });
    } catch (e) {
      if (e instanceof HttpError && e.kind === "not_found") return;
      throw e;
    }
  }
}

/** Documented order statuses: on-hold, pending, sending-to-production, in-production, canceled, fulfilled, partially-fulfilled, payment-not-received, has-issues. */
export function mapPrintifyStatus(o: PfyOrder): SupplierTracking {
  const ship = o.shipments?.[0];
  const base = { externalOrderId: o.id, trackingNumber: ship?.number, carrier: ship?.carrier, updatedAt: o.fulfilled_at ?? o.created_at };
  const delivered = (o.shipments ?? []).length > 0 && (o.shipments ?? []).every((s) => !!s.delivered_at);
  switch (o.status) {
    case "fulfilled": return { ...base, status: delivered ? "DELIVERED" : "SHIPPED" };
    case "partially-fulfilled": return { ...base, status: "SHIPPED" };
    case "canceled": return { ...base, status: "CANCELLED" };
    case "has-issues":
    case "payment-not-received": return { ...base, status: "EXCEPTION" };
    default: return { ...base, status: "PENDING" }; // on-hold, pending, sending-to-production, in-production
  }
}

function stripHtml(s: string): string {
  return s.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}
