import { HttpClient, dollarsToCents } from "../http";
import {
  SupplierError, type ConnectionProbe, type FreightQuote, type FreightRequest, type SupplierAdapter, type SupplierOrderRequest,
  type SupplierOrderResult, type SupplierProductDetail, type SupplierProductSummary, type SupplierTracking,
} from "../types";

/**
 * Prodigi Print API v4 (written from https://www.prodigi.com/print-api/docs/v4/, tested with recorded responses only).
 *
 * Prodigi makes products from submitted artwork; it has no retail catalogue. SMASH's catalogue for Prodigi is a list of
 * templates: one original design (a public HTTPS image) on one Prodigi SKU with fixed attributes. Costs come from
 * Prodigi's own quotes, never estimates. Endpoints used: GET /Orders (connection check), GET /products/{sku},
 * POST /quotes, POST /Orders, GET /Orders/{id}, POST /Orders/{id}/actions/cancel. Header: X-API-Key.
 *
 * Sandbox by default (accepts the same calls, makes and charges nothing). Orders stay off until allowOrders is set,
 * and the live API bills the Prodigi account for every order, so live ordering is an owner decision.
 */
export const PRODIGI_SANDBOX_URL = "https://api.sandbox.prodigi.com/v4.0";
export const PRODIGI_LIVE_URL = "https://api.prodigi.com/v4.0";
const SHIPPING_METHODS = ["Budget", "Standard", "StandardPlus", "Express", "Overnight"] as const;

export interface ProdigiTemplate {
  id: string;               // SMASH's id for this design-on-product
  title: string;
  description: string;
  category: string;
  sku: string;              // Prodigi product SKU
  attributes?: Record<string, string>;
  designUrl: string;        // public https image of original or licensed artwork
  printArea?: string;       // default "default"
  sizing?: "fillPrintArea" | "fitPrintArea" | "stretchToPrintArea";
  previewUrl?: string;      // image shown in the store (a mockup)
}
export interface ProdigiOptions { apiKey: string; sandbox?: boolean; allowOrders?: boolean; templates?: ProdigiTemplate[]; fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void> }

type Money = { amount: string; currency: string };
type Quote = { shipmentMethod: string; costSummary: { items?: Money; shipping?: Money; totalCost?: Money }; shipments?: unknown[] };
type ProdigiOrder = { id: string; status?: { stage?: string; issues?: unknown[] }; shipments?: { status?: string; carrier?: { name?: string; service?: string } | string; tracking?: { number?: string; url?: string } }[] };

export function prodigiShippingMethod(method: string): string {
  const m = SHIPPING_METHODS.find((x) => x.toLowerCase() === method.trim().toLowerCase());
  if (!m) throw new SupplierError(`Prodigi has no shipping method "${method}"`, "prodigi", false);
  return m;
}

/** Prodigi amounts are decimal strings with a currency. Only USD is accepted, so nothing is silently converted. */
function usdCents(m: Money | undefined, what: string): number {
  if (!m) return 0;
  if (m.currency?.toUpperCase() !== "USD") throw new SupplierError(`Prodigi quoted ${what} in ${m.currency}, not USD`, "prodigi", false);
  return dollarsToCents(m.amount);
}

export function validateTemplate(t: ProdigiTemplate): string | null {
  if (!t.id || !t.sku || !t.title) return "missing id, SKU or title";
  try { if (new URL(t.designUrl).protocol !== "https:") return "artwork must be an https link"; } catch { return "artwork link is not a valid URL"; }
  return null;
}

export class ProdigiAdapter implements SupplierAdapter {
  readonly code = "prodigi";
  readonly name = "Prodigi";
  readonly supportsNeutralPackaging = true; // Prodigi ships unbranded by default (branding is an optional extra); confirm on the first order
  private readonly http: HttpClient;
  private readonly templates: Map<string, ProdigiTemplate>;

  constructor(private readonly o: ProdigiOptions) {
    if (!o.apiKey) throw new SupplierError("Prodigi API key is required", "prodigi", false);
    this.templates = new Map((o.templates ?? []).filter((t) => !validateTemplate(t)).map((t) => [t.id, t]));
    this.http = new HttpClient({
      supplier: "prodigi",
      baseUrl: o.sandbox === false ? PRODIGI_LIVE_URL : PRODIGI_SANDBOX_URL,
      headers: () => ({ "X-API-Key": o.apiKey }),
      fetchImpl: o.fetchImpl, sleep: o.sleep,
      buckets: [{ match: "", max: 5, perMs: 1000 }], // no published limit found; stay gentle
    });
  }

  get sandbox() { return this.o.sandbox !== false; }

  async probeConnection(): Promise<ConnectionProbe> {
    await this.http.get<unknown>("/Orders"); // read-only list of orders
    return { ok: true, message: `Prodigi ${this.sandbox ? "sandbox" : "live"} key works; ${this.templates.size} design${this.templates.size === 1 ? "" : "s"} ready` };
  }

  async searchProducts(q: { keyword?: string; page: number; pageSize: number }): Promise<SupplierProductSummary[]> {
    const k = q.keyword?.toLowerCase().trim();
    const all = [...this.templates.values()].filter((t) => !k || `${t.title} ${t.category}`.toLowerCase().includes(k));
    return all.slice((q.page - 1) * q.pageSize, q.page * q.pageSize).map((t) => ({ externalId: t.id, title: t.title, imageUrls: [t.previewUrl ?? t.designUrl], category: t.category, brand: "SMASH", sellPriceCents: 0 }));
  }

  private item(t: ProdigiTemplate, copies: number) {
    return { sku: t.sku, copies, attributes: t.attributes ?? {}, assets: [{ printArea: t.printArea ?? "default" }] };
  }

  private async quote(items: { t: ProdigiTemplate; copies: number }[], country: string, shippingMethod?: string): Promise<Quote[]> {
    const r = await this.http.post<{ outcome: string; quotes?: Quote[] }>("/quotes", {
      ...(shippingMethod ? { shippingMethod } : {}), destinationCountryCode: country, currencyCode: "USD", items: items.map((i) => this.item(i.t, i.copies)),
    }, { idempotent: true });
    if (!r.data.quotes?.length) throw new SupplierError(`Prodigi could not quote (${r.data.outcome})`, "prodigi", false);
    return r.data.quotes;
  }

  /** Product details plus a real US quote. A product that does not ship to the US is not offered. */
  async getProduct(externalId: string): Promise<SupplierProductDetail | null> {
    const t = this.templates.get(externalId);
    if (!t) return null;
    const p = await this.http.get<{ product?: { sku: string; description?: string; productDimensions?: { width?: number; height?: number; units?: string }; variants?: { attributes?: Record<string, string>; shipsTo?: string[] }[] } }>(`/products/${encodeURIComponent(t.sku)}`);
    const variant = (p.data.product?.variants ?? []).find((v) => Object.entries(t.attributes ?? {}).every(([k, val]) => v.attributes?.[k] === val));
    if (!variant || !(variant.shipsTo ?? []).includes("US")) return null;
    const [q] = await this.quote([{ t, copies: 1 }], "US", "Standard");
    const d = p.data.product?.productDimensions;
    return {
      externalId: t.id, title: t.title, imageUrls: [t.previewUrl ?? t.designUrl], category: t.category, brand: "SMASH", sellPriceCents: 0,
      description: `${t.description}${d?.width && d?.height ? `\n\nSize: ${d.width} x ${d.height} ${d.units ?? ""}`.trimEnd() : ""}\n\nMade to order by Prodigi.`,
      variants: [{ externalVariantId: t.id, sku: t.sku, optionLabel: Object.values(t.attributes ?? {}).join(" / ") || "Standard", costCents: usdCents(q.costSummary.items, "the item"), stock: 999 }],
    };
  }

  async getFreight(req: FreightRequest): Promise<FreightQuote[]> {
    const items = req.items.map((i) => {
      const t = this.templates.get(i.externalVariantId);
      if (!t) throw new SupplierError(`unknown Prodigi design ${i.externalVariantId}`, "prodigi", false);
      return { t, copies: i.quantity };
    });
    const quotes = await this.quote(items, req.destinationCountry);
    return quotes.map((q) => ({ method: q.shipmentMethod, costCents: usdCents(q.costSummary.shipping, "shipping") }));
  }

  async createOrder(req: SupplierOrderRequest): Promise<SupplierOrderResult> {
    if (!this.o.allowOrders) throw new SupplierError("Prodigi ordering is switched off in the connection settings", "prodigi", false);
    const s = req.shipping;
    const r = await this.http.post<{ outcome: string; order?: ProdigiOrder }>("/Orders", {
      merchantReference: req.orderNumber,
      idempotencyKey: req.idempotencyKey,
      shippingMethod: prodigiShippingMethod(req.shippingMethod),
      recipient: {
        name: s.customerName || "Customer", ...(s.phone ? { phoneNumber: s.phone } : {}),
        address: { line1: s.address, postalOrZipCode: s.zip ?? "", countryCode: s.countryCode, townOrCity: s.city, stateOrCounty: s.province },
      },
      items: req.items.map((i) => {
        const t = this.templates.get(i.externalVariantId);
        if (!t) throw new SupplierError(`unknown Prodigi design ${i.externalVariantId}`, "prodigi", false);
        return { merchantReference: t.id, sku: t.sku, copies: i.quantity, sizing: t.sizing ?? "fillPrintArea", attributes: t.attributes ?? {}, assets: [{ printArea: t.printArea ?? "default", url: t.designUrl }] };
      }),
    }, { idempotent: true }); // the idempotencyKey makes a repeat return the same order (outcome alreadyExists)
    const ok = ["created", "onhold", "createdwithissues", "alreadyexists"];
    if (!ok.includes(String(r.data.outcome).toLowerCase()) || !r.data.order?.id) throw new SupplierError(`Prodigi refused the order (${r.data.outcome})`, "prodigi", false);
    return { externalOrderId: r.data.order.id, costCents: 0, status: "SUBMITTED" };
  }

  async getTracking(externalOrderId: string): Promise<SupplierTracking | null> {
    const r = await this.http.get<{ order?: ProdigiOrder }>(`/Orders/${encodeURIComponent(externalOrderId)}`);
    const o = r.data.order;
    if (!o) return null;
    const shipped = (o.shipments ?? []).find((x) => x.tracking?.number);
    const stage = o.status?.stage;
    const carrier = shipped ? (typeof shipped.carrier === "string" ? shipped.carrier : shipped.carrier?.name) : undefined;
    return {
      externalOrderId,
      status: stage === "Cancelled" ? "CANCELLED" : stage === "Complete" || shipped ? "SHIPPED" : "PENDING",
      trackingNumber: shipped?.tracking?.number, carrier,
    };
  }

  async cancelOrder(externalOrderId: string): Promise<void> {
    const r = await this.http.post<{ outcome: string }>(`/Orders/${encodeURIComponent(externalOrderId)}/actions/cancel`, {}, { idempotent: true });
    if (String(r.data.outcome).toLowerCase() !== "cancelled") throw new SupplierError(`Prodigi could not cancel (${r.data.outcome})`, "prodigi", false);
  }
}
