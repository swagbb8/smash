import type {
  FreightQuote, FreightRequest, SupplierAdapter, SupplierOrderRequest, SupplierOrderResult,
  SupplierProductDetail, SupplierProductSummary, SupplierTracking,
} from "../types";
import { SupplierError } from "../types";
import { xmlRecords } from "./xml";
import { checkFeedUrl, safeFeedFetch } from "./safe-fetch";

// Generic authorised-feed adapter. Reads a CSV or JSON product feed supplied by the vendor.
// It is read-only: a feed cannot place orders, so order methods throw and fulfilment stays manual
// for feed suppliers until an order channel is confirmed.

export interface FeedMapping {
  format: "csv" | "json" | "xml";
  idField: string;      // product/variant id column or key
  titleField: string;
  priceField: string;   // supplier cost in dollars
  stockField: string;
  imageField?: string;  // may contain one URL
  skuField?: string;
  categoryField?: string;
  descriptionField?: string;
  weightField?: string; // grams
  brandField?: string;
  restrictedField?: string; // truthy value = restricted
  recalledField?: string;
  listField?: string;   // JSON: path to the array, e.g. "data.items". XML: repeated item tag, e.g. "item"
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** Minimal RFC-4180 CSV parser (quoted fields, escaped quotes, CRLF/LF). */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') inQ = false;
      else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((x) => x !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((x) => x !== "")) rows.push(row);
  const [head, ...body] = rows;
  if (!head) return [];
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? "").trim()])));
}

function getPath(obj: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), obj);
}

export function parseFeed(text: string, m: FeedMapping): Record<string, string>[] {
  if (m.format === "csv") return parseCsv(text);
  if (m.format === "xml") {
    if (!m.listField) throw new Error("XML feed: set the item tag in listField");
    return xmlRecords(text, m.listField);
  }
  const json = JSON.parse(text) as unknown;
  const list = m.listField ? getPath(json, m.listField) : json;
  if (!Array.isArray(list)) throw new Error("JSON feed: list not found at listField");
  return list.map((r) => Object.fromEntries(Object.entries(r as Record<string, unknown>).map(([k, v]) => [k, v === null || v === undefined ? "" : String(v)])));
}

const truthy = (v: string | undefined) => !!v && !["0", "false", "no", "n", ""].includes(v.trim().toLowerCase());

/** Converts feed rows to supplier products. Rows missing an id, title or valid price are skipped and counted. */
export function rowsToProducts(rows: Record<string, string>[], m: FeedMapping) {
  const products: SupplierProductDetail[] = [];
  let skipped = 0;
  for (const r of rows) {
    const id = r[m.idField];
    const title = r[m.titleField];
    const price = Number(r[m.priceField]);
    if (!id || !title || !Number.isFinite(price) || price <= 0) { skipped++; continue; }
    const stock = Math.max(0, Math.floor(Number(r[m.stockField]) || 0));
    products.push({
      externalId: id,
      title,
      description: m.descriptionField ? r[m.descriptionField] ?? "" : "",
      imageUrls: m.imageField && r[m.imageField] && /^https:\/\//.test(r[m.imageField]) ? [r[m.imageField]] : [],
      category: m.categoryField ? r[m.categoryField] || undefined : undefined,
      brand: m.brandField ? r[m.brandField] || undefined : undefined,
      sellPriceCents: Math.round(price * 100),
      variants: [{
        externalVariantId: m.skuField && r[m.skuField] ? r[m.skuField] : id,
        sku: m.skuField ? r[m.skuField] : undefined,
        optionLabel: "Standard",
        costCents: Math.round(price * 100),
        stock,
        weightGrams: m.weightField ? Number(r[m.weightField]) || undefined : undefined,
      }],
      restricted: m.restrictedField ? truthy(r[m.restrictedField]) : false,
      recalled: m.recalledField ? truthy(r[m.recalledField]) : false,
    });
  }
  return { products, skipped };
}

export class GenericFeedAdapter implements SupplierAdapter {
  readonly code: string;
  readonly name: string;
  readonly supportsNeutralPackaging = false;
  private cache: SupplierProductDetail[] | null = null;

  constructor(
    code: string,
    name: string,
    private readonly feedUrl: string,
    private readonly mapping: FeedMapping,
    private readonly authHeader?: string,
    private readonly fetchImpl: FetchLike = safeFeedFetch,
  ) {
    this.code = code;
    this.name = name;
    try { checkFeedUrl(feedUrl); } catch (e) { throw new SupplierError((e as Error).message, code, false); }
  }

  async load(): Promise<SupplierProductDetail[]> {
    const res = await this.fetchImpl(this.feedUrl, { headers: this.authHeader ? { Authorization: this.authHeader } : {} });
    if (!res.ok) throw new SupplierError(`feed HTTP ${res.status}`, this.code, res.status >= 500);
    let rows: Record<string, string>[];
    try {
      rows = parseFeed(await res.text(), this.mapping);
    } catch (e) {
      // Parser messages describe the file, never the credentials, so they are safe to show.
      throw new SupplierError(`feed could not be parsed: ${(e as Error).message}`, this.code, false);
    }
    const { products } = rowsToProducts(rows, this.mapping);
    this.cache = products;
    return products;
  }

  private async ensure() { return this.cache ?? (await this.load()); }

  async searchProducts(q: { keyword?: string; page: number; pageSize: number }): Promise<SupplierProductSummary[]> {
    const all = await this.ensure();
    return all
      .filter((p) => !q.keyword || p.title.toLowerCase().includes(q.keyword.toLowerCase()))
      .slice((q.page - 1) * q.pageSize, q.page * q.pageSize);
  }
  async getProduct(externalId: string): Promise<SupplierProductDetail | null> {
    return (await this.ensure()).find((p) => p.externalId === externalId) ?? null;
  }
  async getFreight(_req: FreightRequest): Promise<FreightQuote[]> {
    // Feeds rarely include freight. Shipping must come from the shipping-weight module, not guessed here.
    return [];
  }
  async createOrder(_req: SupplierOrderRequest): Promise<SupplierOrderResult> {
    throw new SupplierError("feed suppliers cannot receive orders; place the order with the supplier manually", this.code, false);
  }
  async getTracking(_id: string): Promise<SupplierTracking | null> {
    throw new SupplierError("feed suppliers do not provide tracking", this.code, false);
  }
  async cancelOrder(_id: string): Promise<void> {
    throw new SupplierError("feed suppliers cannot cancel orders", this.code, false);
  }
}
