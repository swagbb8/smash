import type {
  CatalogPage, ConnectionProbe, FreightQuote, FreightRequest, SupplierAdapter, SupplierOrderRequest, SupplierOrderResult,
  SupplierProductDetail, SupplierProductSummary, SupplierTracking, SupplierVariantDetail,
} from "../types";
import { SupplierError } from "../types";
import { HttpClient, HttpError, type FetchLike } from "../http";

// BigBuy adapter (REST API, https://api.bigbuy.eu; sandbox https://api.sandbox.bigbuy.eu).
// Implemented against the official Swagger/OpenAPI spec (https://api.bigbuy.eu/rest/doc.json) and the BigBuy API guide
// (https://www.bigbuy.eu/public/doc/Guia_API_BigBuy_EN.pdf). Fixtures are transcribed from those documents.
// NOT yet exercised against the live API (no credentials available).
//
// Notes the owner must know:
//  - Prices are in EUR. `fxRate` (EUR to USD) is REQUIRED so costs are never silently wrong.
//  - Bulk catalogue endpoints are rate limited to about 10 calls/hour each. A walk loads one first-level taxonomy at a
//    time (5 bulk calls) and the importer resumes on the next run when a limit is hit.
//  - Orders are charged at creation. createOrder refuses unless allowOrders is on; it always runs /order/check first.
//  - The API has no cancellation endpoint.

export const BIGBUY_BASE_URL = "https://api.bigbuy.eu";
export const BIGBUY_SANDBOX_URL = "https://api.sandbox.bigbuy.eu";

export interface BigBuyOptions {
  apiKey: string;
  fxRate: number;             // EUR -> USD multiplier applied to every price
  sandbox?: boolean;
  allowOrders?: boolean;
  quotePostcode?: string;     // postcode used for shipping estimates during import (default US 10001)
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: () => number;
}

interface BbProduct { id: number; sku: string; weight?: number; wholesalePrice: string | number; active?: number; taxonomy?: number; category?: number; manufacturer?: number; condition?: string }
interface BbVariation { id: number; sku: string; product: number; wholesalePrice: number; extraWeight?: number }
interface BbInfo { id: number; sku?: string; name: string; description?: string; isoCode?: string }
interface BbImages { id: number; images: { url: string; isCover?: boolean; position?: number; logo?: boolean; marketingPhoto?: number; packagingPhoto?: number }[] }
interface BbStock { id: number; sku?: string; stocks: { quantity: number; minHandlingDays: number; maxHandlingDays: number }[] }
interface BbTaxonomy { id: number; name: string; parentTaxonomy?: number }

interface TaxData {
  products: BbProduct[];
  variations: Map<number, BbVariation[]>;
  info: Map<number, BbInfo>;
  images: Map<number, BbImages["images"]>;
  stock: Map<number, number>;
  varStock: Map<number, number>;
  names: string;
}

export class BigBuyAdapter implements SupplierAdapter {
  readonly code = "bigbuy";
  readonly name = "BigBuy";
  readonly supportsNeutralPackaging = false; // BigBuy ships in its own branded cartons; do not promise blind shipping
  private readonly http: HttpClient;
  private taxonomies: BbTaxonomy[] | null = null;
  private readonly taxCache = new Map<number, TaxData>();

  constructor(private readonly o: BigBuyOptions) {
    if (!o.apiKey) throw new SupplierError("BigBuy API key is required", "bigbuy", false);
    if (!(o.fxRate > 0)) throw new SupplierError("BigBuy prices are in EUR: set a positive EUR to USD rate", "bigbuy", false);
    this.http = new HttpClient({
      supplier: "bigbuy",
      baseUrl: o.sandbox ? BIGBUY_SANDBOX_URL : BIGBUY_BASE_URL,
      headers: () => ({ Authorization: `Bearer ${o.apiKey}` }),
      fetchImpl: o.fetchImpl, sleep: o.sleep, now: o.now, random: o.random,
      // Documented per-endpoint limits: single calls 1/s; bulk catalogue endpoints 10/h (information 24/h, taxonomies 5/h).
      buckets: [
        { match: "/rest/catalog/products.json", exact: true, max: 10, perMs: 3_600_000 },
        { match: "/rest/catalog/productsvariations.json", exact: true, max: 10, perMs: 3_600_000 },
        { match: "/rest/catalog/productsimages.json", exact: true, max: 10, perMs: 3_600_000 },
        { match: "/rest/catalog/productsstockbyhandlingdays.json", exact: true, max: 10, perMs: 3_600_000 },
        { match: "/rest/catalog/productsvariationsstockbyhandlingdays.json", exact: true, max: 10, perMs: 3_600_000 },
        { match: "/rest/catalog/productsinformation.json", exact: true, max: 24, perMs: 3_600_000 },
        { match: "/rest/catalog/taxonomies.json", exact: true, max: 5, perMs: 3_600_000 },
        { match: "", max: 1, perMs: 1000 },
      ],
      maxWaitMs: 15_000, // never sleep for minutes: stop, keep the cursor, resume next run
    });
  }

  private usd(eur: number | string): number {
    return Math.round(Number(eur) * this.o.fxRate * 100);
  }

  async probeConnection(): Promise<ConnectionProbe> {
    try {
      await this.http.get("/rest/user/auth/status.json");
      return { ok: true, message: `BigBuy accepted the API key${this.o.sandbox ? " (sandbox)" : ""}` };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }

  private async firstLevel(): Promise<BbTaxonomy[]> {
    if (this.taxonomies) return this.taxonomies;
    const r = await this.http.get<BbTaxonomy[]>("/rest/catalog/taxonomies.json", { query: { firstLevel: "" } });
    this.taxonomies = [...(r.data ?? [])].sort((a, b) => a.id - b.id);
    return this.taxonomies;
  }

  private async loadTaxonomy(t: BbTaxonomy): Promise<TaxData> {
    const hit = this.taxCache.get(t.id);
    if (hit) return hit;
    const q = { parentTaxonomy: t.id };
    const products = (await this.http.get<BbProduct[]>("/rest/catalog/products.json", { query: q })).data ?? [];
    const variationsRaw = (await this.http.get<BbVariation[]>("/rest/catalog/productsvariations.json", { query: q })).data ?? [];
    const infoRaw = (await this.http.get<BbInfo[]>("/rest/catalog/productsinformation.json", { query: { ...q, isoCode: "en" } })).data ?? [];
    const imgRaw = (await this.http.get<BbImages[]>("/rest/catalog/productsimages.json", { query: q })).data ?? [];
    const stockRaw = (await this.http.get<BbStock[]>("/rest/catalog/productsstockbyhandlingdays.json", { query: q })).data ?? [];
    const varStockRaw = (await this.http.get<BbStock[]>("/rest/catalog/productsvariationsstockbyhandlingdays.json", { query: q })).data ?? [];
    const sum = (s: BbStock) => s.stocks.reduce((n, x) => n + Math.max(0, x.quantity), 0);
    const variations = new Map<number, BbVariation[]>();
    for (const v of variationsRaw) variations.set(v.product, [...(variations.get(v.product) ?? []), v]);
    const data: TaxData = {
      products,
      variations,
      info: new Map(infoRaw.map((i) => [i.id, i])),
      images: new Map(imgRaw.map((i) => [i.id, i.images ?? []])),
      stock: new Map(stockRaw.map((s) => [s.id, sum(s)])),
      varStock: new Map(varStockRaw.map((s) => [s.id, sum(s)])),
      names: t.name,
    };
    this.taxCache.clear(); // keep memory bounded to one taxonomy
    this.taxCache.set(t.id, data);
    return data;
  }

  private toDetail(p: BbProduct, d: TaxData): SupplierProductDetail | null {
    if (p.active === 0) return null;
    const info = d.info.get(p.id);
    if (!info?.name) return null;
    const imgs = [...(d.images.get(p.id) ?? [])]
      .filter((i) => !i.logo && i.url?.startsWith("https://"))
      .sort((a, b) => Number(!!b.isCover) - Number(!!a.isCover) || (a.position ?? 0) - (b.position ?? 0))
      .map((i) => i.url);
    const vars = d.variations.get(p.id);
    const variants: SupplierVariantDetail[] = vars?.length
      ? vars.map((v) => ({
          externalVariantId: v.sku, sku: v.sku, optionLabel: v.sku, costCents: this.usd(v.wholesalePrice),
          stock: d.varStock.get(v.id) ?? 0, weightGrams: p.weight ? Math.round((p.weight + (v.extraWeight ?? 0)) * 1000) : undefined,
        }))
      : [{ externalVariantId: p.sku, sku: p.sku, optionLabel: "Standard", costCents: this.usd(p.wholesalePrice), stock: d.stock.get(p.id) ?? 0, weightGrams: p.weight ? Math.round(p.weight * 1000) : undefined }];
    const usable = variants.filter((v) => v.costCents > 0);
    if (usable.length === 0) return null;
    return {
      externalId: String(p.id),
      title: info.name,
      description: (info.description ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim(),
      imageUrls: imgs,
      category: d.names,
      sellPriceCents: Math.min(...usable.map((v) => v.costCents)),
      variants: usable,
    };
  }

  /** Cursor format: "<taxonomyId>:<offset>" over first-level taxonomies in id order; null = start. */
  async listCatalogPage(cursor: string | null, pageSize: number): Promise<CatalogPage> {
    const taxes = await this.firstLevel();
    if (taxes.length === 0) return { items: [], nextCursor: null };
    let idx = 0;
    let offset = 0;
    if (cursor) {
      const [tid, off] = cursor.split(":").map(Number);
      idx = taxes.findIndex((t) => t.id === tid);
      if (idx < 0 || !Number.isInteger(off) || off < 0) throw new SupplierError("invalid BigBuy cursor", "bigbuy", false);
      offset = off;
    }
    const data = await this.loadTaxonomy(taxes[idx]);
    const slice = data.products.slice(offset, offset + pageSize);
    const items = slice.map((p) => this.toDetail(p, data)).filter((x): x is SupplierProductDetail => !!x);
    const nextOffset = offset + slice.length;
    if (nextOffset < data.products.length) return { items, nextCursor: `${taxes[idx].id}:${nextOffset}` };
    return { items, nextCursor: idx + 1 < taxes.length ? `${taxes[idx + 1].id}:0` : null };
  }

  async searchProducts(q: { keyword?: string; page: number; pageSize: number }): Promise<SupplierProductSummary[]> {
    // Page numbers map onto the same walk: page N is the Nth slice of the catalogue in cursor order.
    let cursor: string | null = null;
    let page: CatalogPage = { items: [], nextCursor: null };
    for (let i = 1; i <= q.page; i++) {
      page = await this.listCatalogPage(cursor, q.pageSize);
      if (i < q.page) { if (!page.nextCursor) return []; cursor = page.nextCursor; }
    }
    return page.items.filter((x) => !q.keyword || x.title.toLowerCase().includes(q.keyword.toLowerCase()));
  }

  async getProduct(externalId: string): Promise<SupplierProductDetail | null> {
    // Single-product reads are cheap (1/s), unlike the bulk endpoints.
    try {
      const p = (await this.http.get<BbProduct>(`/rest/catalog/product/${externalId}.json`)).data;
      const info = (await this.http.get<BbInfo>(`/rest/catalog/productinformation/${externalId}.json`, { query: { isoCode: "en" } })).data;
      const imgs = (await this.http.get<BbImages["images"]>(`/rest/catalog/productimages/${externalId}.json`)).data ?? [];
      const stock = (await this.http.get<BbStock>(`/rest/catalog/productstockbyhandlingdays/${externalId}.json`)).data;
      const vars = (await this.http.get<BbVariation[]>(`/rest/catalog/productvariations/${externalId}.json`)).data ?? [];
      const d: TaxData = {
        products: [p], variations: new Map([[p.id, vars]]), info: new Map([[p.id, info]]), images: new Map([[p.id, imgs]]),
        stock: new Map([[p.id, stock ? stock.stocks.reduce((n, x) => n + Math.max(0, x.quantity), 0) : 0]]), varStock: new Map(), names: "",
      };
      for (const v of vars) {
        try {
          const vs = (await this.http.get<BbStock>(`/rest/catalog/productvariationsstockbyhandlingdays/${v.id}.json`)).data;
          d.varStock.set(v.id, vs.stocks.reduce((n, x) => n + Math.max(0, x.quantity), 0));
        } catch (e) { if (!(e instanceof HttpError && e.kind === "not_found")) throw e; }
      }
      return this.toDetail(p, d);
    } catch (e) {
      if (e instanceof HttpError && e.kind === "not_found") return null;
      throw e;
    }
  }

  async getFreight(req: FreightRequest): Promise<FreightQuote[]> {
    const r = await this.http.post<{ shippingOptions: { shippingService: { id?: string; delay?: string; name?: string; serviceName?: string }; cost: number }[] }[]>(
      "/rest/shipping/orders.json",
      { order: { delivery: { isoCountry: req.destinationCountry, postcode: this.o.quotePostcode ?? "10001" }, products: req.items.map((i) => ({ reference: i.externalVariantId, quantity: i.quantity })) } },
      { idempotent: true },
    );
    const quotes: FreightQuote[] = [];
    for (const g of r.data ?? []) {
      for (const opt of g.shippingOptions ?? []) {
        const days = parseDelay(opt.shippingService?.delay);
        quotes.push({ method: opt.shippingService?.serviceName ?? opt.shippingService?.name ?? opt.shippingService?.id ?? "standard", costCents: this.usd(opt.cost), minDays: days?.min, maxDays: days?.max });
      }
    }
    return quotes;
  }

  private orderBody(req: SupplierOrderRequest) {
    const s = req.shipping;
    const [first, ...rest] = s.customerName.trim().split(/\s+/);
    return {
      order: {
        internalReference: req.idempotencyKey,
        language: "en",
        paymentMethod: "moneybox", // prepaid BigBuy balance (documented option); never a card the app holds
        shippingAddress: {
          firstName: first || "Customer", lastName: rest.join(" ") || "-", country: s.countryCode, postcode: s.zip ?? "",
          town: s.city, address: s.address, phone: s.phone ?? "", email: "", comment: "",
        },
        products: req.items.map((i) => ({ reference: i.externalVariantId, quantity: i.quantity })),
      },
    };
  }

  async createOrder(req: SupplierOrderRequest): Promise<SupplierOrderResult> {
    // Idempotency: an order with this internal reference may already exist (e.g. a retry after a timeout).
    try {
      const ex = await this.http.get<{ id?: string | number }[] | { id?: string | number }>(`/rest/order/reference/${encodeURIComponent(req.idempotencyKey)}.json`);
      const first = Array.isArray(ex.data) ? ex.data[0] : ex.data;
      if (first?.id) return { externalOrderId: String(first.id), costCents: 0, status: "CONFIRMED" };
    } catch (e) {
      if (!(e instanceof HttpError && (e.kind === "not_found"))) throw e;
    }
    const body = this.orderBody(req);
    const check = await this.http.post<{ total: number }>("/rest/order/check.json", body, { idempotent: true });
    if (!this.o.allowOrders) {
      throw new SupplierError("BigBuy orders are charged on creation: switch on \"Allow BigBuy to place orders\" in the connection center to proceed", "bigbuy", false);
    }
    const r = await this.http.post<{ order_id?: number }>("/rest/order/create.json", body);
    const id = r.data?.order_id ?? Number((r.headers.get("location") ?? "").split("/").pop());
    if (!id || Number.isNaN(Number(id))) throw new SupplierError("BigBuy did not return an order id", "bigbuy", false);
    return { externalOrderId: String(id), costCents: this.usd(check.data.total ?? 0), status: "CONFIRMED" };
  }

  async getTracking(externalOrderId: string): Promise<SupplierTracking | null> {
    let tr: { trackings?: { trackingNumber?: string; statusDescription?: string; statusDate?: string; carrier?: { id?: string; name?: string } }[] }[] = [];
    try {
      tr = (await this.http.get<typeof tr>(`/rest/tracking/order/${externalOrderId}.json`, { query: { isoCode: "en" } })).data ?? [];
    } catch (e) {
      if (!(e instanceof HttpError && e.kind === "not_found")) throw e;
    }
    const events = tr.flatMap((t) => t.trackings ?? []);
    if (events.length > 0) {
      const last = events[events.length - 1];
      return {
        externalOrderId,
        status: /deliver/i.test(last.statusDescription ?? "") && !/out for|attempt/i.test(last.statusDescription ?? "") ? "DELIVERED" : "SHIPPED",
        trackingNumber: last.trackingNumber, carrier: last.carrier?.name ?? last.carrier?.id, updatedAt: last.statusDate,
      };
    }
    try {
      const o = (await this.http.get<{ status?: string }>(`/rest/order/${externalOrderId}.json`)).data;
      return { externalOrderId, status: /cancel/i.test(o.status ?? "") ? "CANCELLED" : "PENDING" };
    } catch (e) {
      if (e instanceof HttpError && e.kind === "not_found") return null;
      throw e;
    }
  }

  async cancelOrder(_externalOrderId: string): Promise<void> {
    throw new SupplierError("the BigBuy API has no order cancellation endpoint; contact BigBuy support to cancel", "bigbuy", false);
  }
}

/** BigBuy service delay strings look like "24/48h" or "2-4 days"; returns a best-effort day range. */
export function parseDelay(delay: string | undefined): { min: number; max: number } | undefined {
  if (!delay) return undefined;
  const nums = (delay.match(/\d+/g) ?? []).map(Number);
  if (nums.length === 0) return undefined;
  const isHours = /h/i.test(delay) && !/day|d\b/i.test(delay);
  const conv = (n: number) => (isHours ? Math.max(1, Math.ceil(n / 24)) : n);
  return { min: conv(Math.min(...nums)), max: conv(Math.max(...nums)) };
}
