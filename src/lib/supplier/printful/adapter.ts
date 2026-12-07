import type {
  CatalogPage, ConnectionProbe, FreightQuote, FreightRequest, SupplierAdapter, SupplierOrderRequest, SupplierOrderResult,
  SupplierProductDetail, SupplierProductSummary, SupplierTracking, SupplierVariantDetail,
} from "../types";
import { SupplierError } from "../types";
import { HttpClient, HttpError, dollarsToCents, type FetchLike } from "../http";

// Printful adapter (REST API v1, https://api.printful.com).
// Implemented against the official documentation (https://developers.printful.com/docs/) and recorded
// fixtures transcribed from it. NOT yet exercised against the live API (no credentials available).
//
// What is sellable: the SYNC PRODUCTS in the owner's Printful store (GET /store/products). Printful's blank
// catalogue has no designs, so it cannot be sold without them. Cost per variant comes from the catalogue
// (GET /products/{id} -> variants[].price). Orders are created as DRAFTS unless autoConfirm is on, so nothing is
// charged until the owner approves it in Printful (or enables auto-confirm in the connection center).

export const PRINTFUL_BASE_URL = "https://api.printful.com";

export interface PrintfulOptions {
  token: string;
  storeId?: string;          // required only for account-level tokens (X-PF-Store-Id)
  autoConfirm?: boolean;     // false (default): order stays a draft; true: submitted for fulfilment, charges the card on file
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: () => number;
}

interface Envelope<T> { code: number; result: T; paging?: { total: number; offset: number; limit: number } }
interface SyncProductRow { id: number; external_id?: string; name: string; variants: number; synced: number; thumbnail_url?: string | null; is_ignored?: boolean }
interface SyncVariant {
  id: number; external_id?: string; sync_product_id: number; name: string; synced?: boolean; variant_id: number;
  retail_price?: string; currency?: string; is_ignored?: boolean; sku?: string | null;
  product?: { variant_id: number; product_id: number; image?: string; name?: string };
  size?: string; color?: string; availability_status?: string;
}
interface CatalogVariant { id: number; product_id: number; name: string; size?: string; color?: string; image?: string; price: string; in_stock?: boolean }
interface CatalogProduct { product: { id: number; title?: string; description?: string; origin_country?: string; type_name?: string; is_discontinued?: boolean }; variants: CatalogVariant[] }
interface PrintfulOrder {
  id: number; external_id?: string | null; status: string;
  costs?: { total?: string; currency?: string };
  shipments?: { carrier?: string; service?: string; tracking_number?: string | number; tracking_url?: string; shipped_at?: number }[];
  updated?: number;
}

const PAGE_MAX = 100;
const IN_STOCK_SENTINEL = 999; // Printful reports availability (in_stock), not quantity.

export class PrintfulAdapter implements SupplierAdapter {
  readonly code = "printful";
  readonly name = "Printful";
  readonly supportsNeutralPackaging = true; // packing-slip branding is configurable per store (per docs); verify in your store settings
  private readonly http: HttpClient;
  private readonly autoConfirm: boolean;
  private readonly catalogCache = new Map<number, CatalogProduct>();
  private readonly syncToCatalogVariant = new Map<string, number>();
  private readonly detailCache = new Map<string, SupplierProductDetail>();

  constructor(o: PrintfulOptions) {
    if (!o.token) throw new SupplierError("Printful token is required", "printful", false);
    this.autoConfirm = !!o.autoConfirm;
    this.http = new HttpClient({
      supplier: "printful",
      baseUrl: PRINTFUL_BASE_URL,
      headers: () => ({ Authorization: `Bearer ${o.token}`, ...(o.storeId ? { "X-PF-Store-Id": o.storeId } : {}) }),
      fetchImpl: o.fetchImpl,
      sleep: o.sleep, now: o.now, random: o.random,
      // Documented: 120 requests / 60 s general; shipping rates drop to 5 / 60 s when item quantity exceeds 100 (we send 1).
      buckets: [{ match: "", max: 110, perMs: 60_000 }],
    });
  }

  async probeConnection(): Promise<ConnectionProbe> {
    try {
      const r = await this.http.get<Envelope<SyncProductRow[]>>("/store/products", { query: { limit: 1 } });
      const total = r.data.paging?.total;
      return { ok: true, message: `Printful accepted the token${total !== undefined ? `; ${total} sync products in the store` : ""}` };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }

  private async catalogProduct(productId: number): Promise<CatalogProduct> {
    const hit = this.catalogCache.get(productId);
    if (hit) return hit;
    const r = await this.http.get<Envelope<CatalogProduct>>(`/products/${productId}`);
    this.catalogCache.set(productId, r.data.result);
    if (this.catalogCache.size > 500) this.catalogCache.delete(this.catalogCache.keys().next().value as number);
    return r.data.result;
  }

  private async buildDetail(id: number | string): Promise<SupplierProductDetail | null> {
    let res;
    try {
      res = await this.http.get<Envelope<{ sync_product: SyncProductRow; sync_variants: SyncVariant[] }>>(`/store/products/${id}`);
    } catch (e) {
      if (e instanceof HttpError && e.kind === "not_found") return null;
      throw e;
    }
    const { sync_product: sp, sync_variants } = res.data.result;
    if (sp.is_ignored) return null;
    const variants: SupplierVariantDetail[] = [];
    const images = new Set<string>();
    if (sp.thumbnail_url) images.add(sp.thumbnail_url);
    let description = "";
    let category: string | undefined;
    let origin: string | undefined;
    for (const sv of sync_variants) {
      if (sv.is_ignored) continue;
      this.syncToCatalogVariant.set(String(sv.id), sv.variant_id);
      const pid = sv.product?.product_id;
      let cost = 0;
      let inStock = false;
      if (pid) {
        const cp = await this.catalogProduct(pid);
        const cv = cp.variants.find((v) => v.id === sv.variant_id);
        cost = dollarsToCents(cv?.price);
        inStock = cv?.in_stock !== false && !cp.product.is_discontinued;
        description ||= (cp.product.description ?? "").trim();
        category ||= cp.product.type_name;
        origin ||= cp.product.origin_country;
      }
      if (sv.product?.image) images.add(sv.product.image);
      if (cost <= 0) continue; // a variant without a catalogue price cannot be costed safely
      variants.push({
        externalVariantId: String(sv.id),
        sku: sv.sku ?? undefined,
        optionLabel: [sv.color, sv.size].filter(Boolean).join(" / ") || sv.name,
        costCents: cost,
        stock: inStock && sv.availability_status !== "discontinued" ? IN_STOCK_SENTINEL : 0,
      });
    }
    if (variants.length === 0) return null;
    const retail = Math.min(...sync_variants.map((v) => dollarsToCents(v.retail_price)).filter((n) => n > 0), Number.POSITIVE_INFINITY);
    const detail: SupplierProductDetail = {
      externalId: String(sp.id),
      title: sp.name,
      description,
      imageUrls: [...images].filter((u) => u.startsWith("https://")),
      category,
      sellPriceCents: Number.isFinite(retail) ? retail : Math.min(...variants.map((v) => v.costCents)),
      variants,
      originCountry: origin,
    };
    this.detailCache.set(detail.externalId, detail);
    return detail;
  }

  /** Walks the store's sync products. The cursor is the numeric offset. */
  async listCatalogPage(cursor: string | null, pageSize: number): Promise<CatalogPage> {
    const offset = cursor ? Number(cursor) : 0;
    if (!Number.isInteger(offset) || offset < 0) throw new SupplierError("invalid Printful cursor", "printful", false);
    const limit = Math.min(Math.max(1, pageSize), PAGE_MAX);
    const r = await this.http.get<Envelope<SyncProductRow[]>>("/store/products", { query: { offset, limit } });
    const rows = r.data.result ?? [];
    const items: SupplierProductDetail[] = [];
    for (const row of rows) {
      const d = await this.buildDetail(row.id);
      if (d) items.push(d);
    }
    const total = r.data.paging?.total ?? offset + rows.length;
    const next = offset + rows.length;
    return { items, nextCursor: rows.length === 0 || next >= total ? null : String(next) };
  }

  async searchProducts(q: { keyword?: string; page: number; pageSize: number }): Promise<SupplierProductSummary[]> {
    const page = await this.listCatalogPage(String((q.page - 1) * Math.min(q.pageSize, PAGE_MAX)), q.pageSize);
    return page.items.filter((p) => !q.keyword || p.title.toLowerCase().includes(q.keyword.toLowerCase()));
  }

  async getProduct(externalId: string): Promise<SupplierProductDetail | null> {
    return this.buildDetail(externalId);
  }

  private async catalogVariantId(syncVariantId: string): Promise<number> {
    const hit = this.syncToCatalogVariant.get(syncVariantId);
    if (hit) return hit;
    const r = await this.http.get<Envelope<{ sync_variant: SyncVariant }>>(`/store/variants/${syncVariantId}`);
    const v = r.data.result.sync_variant.variant_id;
    this.syncToCatalogVariant.set(syncVariantId, v);
    return v;
  }

  async getFreight(req: FreightRequest): Promise<FreightQuote[]> {
    const items = [];
    for (const i of req.items) items.push({ variant_id: await this.catalogVariantId(i.externalVariantId), quantity: i.quantity });
    // state_code is mandatory for US/CA/AU; without it Printful rejects the call, so a country-level quote needs a representative state.
    const recipient: Record<string, string> = { country_code: req.destinationCountry };
    if (req.destinationCountry === "US") recipient.state_code = "IL";
    const r = await this.http.post<Envelope<{ id: string; name: string; rate: string; currency: string; minDeliveryDays?: number; maxDeliveryDays?: number }[]>>(
      "/shipping/rates", { recipient, items }, { idempotent: true },
    );
    return (r.data.result ?? []).map((x) => ({ method: x.id, costCents: dollarsToCents(x.rate), minDays: x.minDeliveryDays, maxDays: x.maxDeliveryDays }));
  }

  private async findByExternalId(externalId: string): Promise<PrintfulOrder | null> {
    try {
      const r = await this.http.get<Envelope<PrintfulOrder>>(`/orders/@${encodeURIComponent(externalId)}`);
      return r.data.result;
    } catch (e) {
      if (e instanceof HttpError && e.kind === "not_found") return null;
      throw e;
    }
  }

  async createOrder(req: SupplierOrderRequest): Promise<SupplierOrderResult> {
    // Idempotency: look the order up by our external id first. A retry after a timeout therefore never creates a second order.
    const existing = await this.findByExternalId(req.idempotencyKey);
    if (existing) return this.toResult(existing);
    const s = req.shipping;
    const body = {
      external_id: req.idempotencyKey,
      shipping: req.shippingMethod && req.shippingMethod !== "Standard" ? req.shippingMethod : "STANDARD",
      recipient: {
        name: s.customerName, address1: s.address, city: s.city, state_code: s.province, country_code: s.countryCode,
        zip: s.zip, phone: s.phone,
      },
      items: req.items.map((i) => ({ sync_variant_id: Number(i.externalVariantId), quantity: i.quantity })),
    };
    if (body.items.some((i) => !Number.isInteger(i.sync_variant_id))) throw new SupplierError("invalid Printful variant id", "printful", false);
    const r = await this.http.post<Envelope<PrintfulOrder>>("/orders", body, { query: { confirm: this.autoConfirm } });
    return this.toResult(r.data.result);
  }

  private toResult(o: PrintfulOrder): SupplierOrderResult {
    return {
      externalOrderId: String(o.id),
      costCents: dollarsToCents(o.costs?.total),
      status: o.status === "draft" ? "SUBMITTED" : "CONFIRMED",
    };
  }

  async getTracking(externalOrderId: string): Promise<SupplierTracking | null> {
    let o: PrintfulOrder;
    try {
      o = (await this.http.get<Envelope<PrintfulOrder>>(`/orders/${externalOrderId}`)).data.result;
    } catch (e) {
      if (e instanceof HttpError && e.kind === "not_found") return null;
      throw e;
    }
    return mapPrintfulStatus(o);
  }

  async cancelOrder(externalOrderId: string): Promise<void> {
    try {
      await this.http.del(`/orders/${externalOrderId}`);
    } catch (e) {
      if (e instanceof HttpError && e.kind === "not_found") return; // already gone
      throw e;
    }
  }
}

/** Printful order statuses (documented): draft, pending, failed, canceled, onhold, inprocess, partial, fulfilled, archived. */
export function mapPrintfulStatus(o: PrintfulOrder): SupplierTracking {
  const ship = o.shipments?.[0];
  const base = {
    externalOrderId: String(o.id),
    trackingNumber: ship?.tracking_number !== undefined ? String(ship.tracking_number) : undefined,
    carrier: ship ? [ship.carrier, ship.service].filter(Boolean).join(" ") || undefined : undefined,
    updatedAt: o.updated ? new Date(o.updated * 1000).toISOString() : undefined,
  };
  switch (o.status) {
    case "fulfilled": return { ...base, status: "SHIPPED" }; // Printful reports shipment, not delivery
    case "partial": return { ...base, status: ship ? "SHIPPED" : "PENDING" };
    case "canceled": return { ...base, status: "CANCELLED" };
    case "failed":
    case "onhold": return { ...base, status: "EXCEPTION" };
    default: return { ...base, status: "PENDING" }; // draft, pending, inprocess, archived
  }
}
