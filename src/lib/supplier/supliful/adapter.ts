import type {
  CatalogPage, ConnectionProbe, FreightQuote, FreightRequest, SupplierAdapter, SupplierOrderRequest, SupplierOrderResult,
  SupplierProductDetail, SupplierProductSummary, SupplierTracking,
} from "../types";
import { SupplierError } from "../types";
import { HttpClient, HttpError, type FetchLike } from "../http";

// Supliful adapter (public REST API, https://public-api.supliful.com/v1).
// Implemented against the official OpenAPI document the API serves at GET /v1/openapi.json and the developer docs at
// https://developers.supliful.com (overview, order lifecycle, webhooks). Fixtures are transcribed from that spec.
// NOT yet exercised against the live API (no key available). The API key comes from the Supliful app (Pro plan or higher).
//
// Honest limits of the public API as documented:
//  - Products expose one `retailPrice` and no separate wholesale cost, so this adapter uses retailPrice as the cost
//    basis (conservative: it can only make us price higher, never sell below cost). Confirm your wholesale price in Supliful.
//  - There is no shipping-rate endpoint. Import therefore needs `shippingEstimateUsd` (from Supliful's pricing page);
//    without it, freight is reported as unavailable and listings stay unpublished rather than being underpriced.
//  - Orders are accepted for ~2 hours (cancellable) and then charged/accepted; createOrder needs allowOrders = on.
//    testMode = on creates documented test_ orders that move only when you drive them, which is the safe rehearsal path.
//  - Supplements are regulated: the compliance (ingestible) gate must stay on for these products.

export const SUPLIFUL_BASE_URL = "https://public-api.supliful.com";

export interface SuplifulOptions {
  apiKey: string;
  allowOrders?: boolean;
  testMode?: boolean;
  shippingEstimateUsd?: number;
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: () => number;
}

interface SfProduct {
  id: string; name: string; shortDescription?: string; description?: string; sku: string | null; retailPrice: number;
  imageUrl: string | null; mockupUrls?: string[];
  weight?: { value: number; unit: "OUNCE" | "POUND" | "GRAM" | "KILOGRAM" };
  available: boolean; status: "active" | "discontinued"; updatedAt: string;
}
interface SfOrder {
  id: string; testMode: boolean; externalOrderId: string | null;
  status: "NEW" | "PROCESSING" | "ACCEPTED" | "IN_PROGRESS" | "COMPLETED" | "CANCELED" | "RETURNED";
  onHold: boolean; onHoldReasons: string[]; createdAt: string;
  shipments: { id: string; status: "pending" | "shipped" | "returned"; trackingNumber: string | null; trackingUrl: string | null; createdAt: string }[];
}

const PAGE_MAX = 100; // the spec gives `limit` without a documented maximum; 100 is a conservative request size
const toGrams = (w?: SfProduct["weight"]) => {
  if (!w) return undefined;
  const f = { GRAM: 1, KILOGRAM: 1000, OUNCE: 28.3495, POUND: 453.592 }[w.unit];
  return Math.round(w.value * f);
};

export class SuplifulAdapter implements SupplierAdapter {
  readonly code = "supliful";
  readonly name = "Supliful";
  readonly supportsNeutralPackaging = true; // orders ship under the merchant's own label per Supliful's white-label model
  private readonly http: HttpClient;

  constructor(private readonly o: SuplifulOptions) {
    if (!o.apiKey) throw new SupplierError("Supliful API key is required", "supliful", false);
    this.http = new HttpClient({
      supplier: "supliful",
      baseUrl: SUPLIFUL_BASE_URL,
      headers: () => ({ Authorization: `Bearer ${o.apiKey}` }),
      fetchImpl: o.fetchImpl, sleep: o.sleep, now: o.now, random: o.random,
      buckets: [{ match: "", max: 5, perMs: 1000 }], // rate limits are not documented; stay gentle and honour Retry-After/429
    });
  }

  async probeConnection(): Promise<ConnectionProbe> {
    try {
      const r = await this.http.get<{ connection: { id: string; name: string | null } }>("/v1/me");
      return { ok: true, message: `Supliful accepted the API key; connection "${r.data.connection?.name ?? r.data.connection?.id}"` };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }

  private toDetail(p: SfProduct): SupplierProductDetail | null {
    if (p.retailPrice <= 0) return null;
    const live = p.available && p.status === "active";
    const imgs = [p.imageUrl, ...(p.mockupUrls ?? [])].filter((u): u is string => !!u && u.startsWith("https://"));
    const desc = [p.shortDescription, p.description].filter(Boolean).join("\n\n");
    return {
      externalId: p.id,
      title: p.name,
      description: desc,
      imageUrls: [...new Set(imgs)],
      category: "Supplements",
      sellPriceCents: Math.round(p.retailPrice * 100),
      variants: [{
        externalVariantId: p.id, sku: p.sku ?? undefined, optionLabel: "Standard",
        costCents: Math.round(p.retailPrice * 100), stock: live ? 999 : 0, weightGrams: toGrams(p.weight),
      }],
    };
  }

  /** The cursor is Supliful's own opaque `nextCursor`; null at the end. */
  async listCatalogPage(cursor: string | null, pageSize: number): Promise<CatalogPage> {
    const r = await this.http.get<{ data: SfProduct[]; nextCursor: string | null }>("/v1/products", {
      query: { limit: Math.min(Math.max(1, pageSize), PAGE_MAX), cursor: cursor ?? undefined },
    });
    const items = (r.data.data ?? []).map((p) => this.toDetail(p)).filter((d): d is SupplierProductDetail => !!d);
    return { items, nextCursor: r.data.nextCursor ?? null };
  }

  async searchProducts(q: { keyword?: string; page: number; pageSize: number }): Promise<SupplierProductSummary[]> {
    let cursor: string | null = null;
    let page: CatalogPage = { items: [], nextCursor: null };
    for (let i = 1; i <= q.page; i++) {
      page = await this.listCatalogPage(cursor, q.pageSize);
      if (i < q.page) { if (!page.nextCursor) return []; cursor = page.nextCursor; }
    }
    return page.items.filter((x) => !q.keyword || x.title.toLowerCase().includes(q.keyword.toLowerCase()));
  }

  async getProduct(externalId: string): Promise<SupplierProductDetail | null> {
    try {
      return this.toDetail((await this.http.get<SfProduct>(`/v1/products/${encodeURIComponent(externalId)}`)).data);
    } catch (e) {
      if (e instanceof HttpError && e.kind === "not_found") return null;
      throw e;
    }
  }

  async getFreight(req: FreightRequest): Promise<FreightQuote[]> {
    if (!(this.o.shippingEstimateUsd && this.o.shippingEstimateUsd > 0)) {
      throw new SupplierError("Supliful has no shipping-rate endpoint; set a shipping estimate in the connection settings", "supliful", false);
    }
    void req;
    return [{ method: "Standard (owner-entered estimate)", costCents: Math.round(this.o.shippingEstimateUsd * 100) }];
  }

  async createOrder(req: SupplierOrderRequest): Promise<SupplierOrderResult> {
    if (!this.o.allowOrders && !this.o.testMode) {
      throw new SupplierError("Supliful orders are charged to your account: switch on \"Allow Supliful to place orders\" (or use test mode) in the connection center", "supliful", false);
    }
    const s = req.shipping;
    const [first, ...rest] = s.customerName.trim().split(/\s+/);
    try {
      const r = await this.http.post<SfOrder>("/v1/orders", {
        externalOrderId: req.idempotencyKey,
        testMode: !!this.o.testMode,
        shippingAddress: {
          firstName: first || "Customer", lastName: rest.join(" ") || "-", name: s.customerName, phone: s.phone,
          address1: s.address, city: s.city, stateCode: s.province, zip: s.zip ?? "", countryCode: s.countryCode,
        },
        lines: req.items.map((i) => ({ productId: i.externalVariantId, quantity: i.quantity })),
      }, { headers: { "idempotency-key": req.idempotencyKey }, idempotent: true });
      // 200 = replay of an earlier identical request, 201 = created (documented); both carry the order.
      return { externalOrderId: r.data.id, costCents: 0, status: r.data.status === "NEW" ? "SUBMITTED" : "CONFIRMED" };
    } catch (e) {
      if (e instanceof HttpError && e.kind === "conflict") {
        throw new SupplierError("Supliful reports an order with this id already exists (order-already-exists); find it in the Supliful app and link it manually", "supliful", false);
      }
      throw e;
    }
  }

  async getTracking(externalOrderId: string): Promise<SupplierTracking | null> {
    let o: SfOrder;
    try { o = (await this.http.get<SfOrder>(`/v1/orders/${encodeURIComponent(externalOrderId)}`)).data; } catch (e) {
      if (e instanceof HttpError && e.kind === "not_found") return null;
      throw e;
    }
    return mapSuplifulStatus(o);
  }

  async cancelOrder(externalOrderId: string): Promise<void> {
    try {
      await this.http.post(`/v1/orders/${encodeURIComponent(externalOrderId)}/cancel`, undefined, { idempotent: true });
    } catch (e) {
      if (e instanceof HttpError && e.kind === "conflict") {
        throw new SupplierError("Supliful can no longer cancel this order (order-not-cancelable: the ~2 hour acceptance window has closed)", "supliful", false);
      }
      if (e instanceof HttpError && e.kind === "not_found") return;
      throw e;
    }
  }
}

export function mapSuplifulStatus(o: SfOrder): SupplierTracking {
  const ship = [...(o.shipments ?? [])].reverse().find((s) => s.status === "shipped") ?? o.shipments?.[0];
  const base = { externalOrderId: o.id, trackingNumber: ship?.trackingNumber ?? undefined, updatedAt: ship?.createdAt ?? o.createdAt };
  if (o.status === "CANCELED") return { ...base, status: "CANCELLED" };
  if (o.status === "RETURNED") return { ...base, status: "EXCEPTION" };
  if (o.onHold) return { ...base, status: "EXCEPTION" };
  if (o.status === "COMPLETED" || o.status === "IN_PROGRESS") return { ...base, status: ship?.status === "shipped" ? "SHIPPED" : "PENDING" };
  return { ...base, status: "PENDING" };
}
