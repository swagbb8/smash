import type {
  CatalogPage, ConnectionProbe, FreightQuote, FreightRequest, SupplierAdapter, SupplierOrderRequest, SupplierOrderResult,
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
  priceField: string;   // supplier cost; "12.50", "12,50", "$12.50" and "12.50 USD" are all accepted
  stockField?: string;  // a number, or text such as "in stock" / "out of stock". Omit if the feed has no stock column
  stockDefault?: number; // used when there is no stock column (default 0 = unavailable, the safe choice)
  imageField?: string;  // may contain one URL, or several joined by imageSeparator
  imageFields?: string[]; // extra image columns (image_2, image_3 ...)
  imageSeparator?: string; // default "|" ("," and ";" also split when this is unset)
  skuField?: string;
  categoryField?: string;
  descriptionField?: string;
  weightField?: string; // grams
  brandField?: string;
  restrictedField?: string; // truthy value = restricted
  recalledField?: string;
  // Product-safety columns (optional). Ingestible products without them are held by the compliance gate.
  upcField?: string;
  ingredientsField?: string;
  allergensField?: string; // comma or semicolon separated; an empty cell is NOT taken as "no allergens"
  netQuantityField?: string;
  manufacturerField?: string;
  caffeineMgField?: string;
  listField?: string;   // JSON: path to the array, e.g. "data.items". XML: repeated item tag, e.g. "item"
  groupField?: string;  // rows sharing this value become variants of ONE product (parent id / handle)
  optionFields?: string[]; // columns joined into the variant label, e.g. ["color", "size"]
  decimalComma?: boolean;  // prices like "12,50" (European)
  priceMultiplier?: number; // currency conversion or cost adjustment applied to the price column (default 1)
  shippingUsd?: number;    // flat shipping estimate per order for this feed (feeds rarely include freight)
  deliveryDaysMax?: number;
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

/** Parses "12.50", "12,50", "$1,299.00", "12.50 USD" into a number, or NaN. */
export function parsePrice(raw: string | undefined, decimalComma = false): number {
  if (!raw) return NaN;
  const m = raw.replace(/\s/g, "").match(/-?[\d.,]+/);
  if (!m) return NaN;
  let t = m[0];
  if (decimalComma) t = t.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, "");
  else t = t.replace(/,/g, ".");
  return Number(t);
}

/** Parses stock from a number or common availability words. Unknown text counts as 0 (never assume stock). */
export function parseStock(raw: string | undefined, fallback = 0): number {
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (Number.isFinite(n)) return Math.max(0, Math.floor(n));
  const t = raw.trim().toLowerCase();
  if (/out[\s_-]?of[\s_-]?stock|unavailable|sold[\s_-]?out|discontinued|^no$|^false$|backorder|preorder/.test(t)) return 0;
  if (/in[\s_-]?stock|available|^yes$|^true$/.test(t)) return 999;
  return 0;
}

function imagesOf(r: Record<string, string>, m: FeedMapping): string[] {
  const raw = [m.imageField, ...(m.imageFields ?? [])].filter((f): f is string => !!f).map((f) => r[f] ?? "");
  const seps = m.imageSeparator ? [m.imageSeparator] : ["|", ";", ","];
  const out: string[] = [];
  for (const v of raw) {
    let parts = [v];
    for (const sep of seps) parts = parts.flatMap((x) => x.split(sep));
    for (const u of parts.map((x) => x.trim())) if (/^https:\/\//.test(u) && !out.includes(u)) out.push(u);
  }
  return out;
}

/** Converts feed rows to supplier products. Rows missing an id, title or valid price are skipped and counted. */
function complianceOf(r: Record<string, string>, m: FeedMapping): SupplierProductDetail["compliance"] {
  const get = (k?: string) => (k ? (r[k] ?? "").trim() : "");
  const c: NonNullable<SupplierProductDetail["compliance"]> = {};
  if (get(m.upcField)) c.upc = get(m.upcField);
  if (get(m.ingredientsField)) c.ingredients = get(m.ingredientsField);
  if (get(m.allergensField)) c.allergens = get(m.allergensField).split(/[;,]/).map((x) => x.trim()).filter(Boolean);
  if (get(m.netQuantityField)) c.netQuantity = get(m.netQuantityField);
  if (get(m.manufacturerField)) c.manufacturer = get(m.manufacturerField);
  const caf = get(m.caffeineMgField);
  if (caf && Number.isFinite(Number(caf))) c.caffeineMg = Number(caf);
  return Object.keys(c).length ? c : undefined;
}

export function rowsToProducts(rows: Record<string, string>[], m: FeedMapping) {
  const products: SupplierProductDetail[] = [];
  const byGroup = new Map<string, SupplierProductDetail>();
  let skipped = 0;
  const mult = m.priceMultiplier && m.priceMultiplier > 0 ? m.priceMultiplier : 1;
  for (const r of rows) {
    const id = r[m.idField];
    const title = r[m.titleField];
    const price = parsePrice(r[m.priceField], m.decimalComma) * mult;
    if (!id || !title || !Number.isFinite(price) || price <= 0) { skipped++; continue; }
    const stock = parseStock(m.stockField ? r[m.stockField] : undefined, m.stockDefault ?? 0);
    const costCents = Math.round(price * 100);
    const label = (m.optionFields ?? []).map((f) => r[f]).filter(Boolean).join(" / ") || "Standard";
    const variant = {
      externalVariantId: m.skuField && r[m.skuField] ? r[m.skuField] : id,
      sku: m.skuField ? r[m.skuField] || undefined : undefined,
      optionLabel: label,
      costCents,
      stock,
      weightGrams: m.weightField ? Number(r[m.weightField]) || undefined : undefined,
    };
    const groupKey = m.groupField ? r[m.groupField] : "";
    const existing = groupKey ? byGroup.get(groupKey) : undefined;
    if (existing) {
      if (!existing.variants.some((v) => v.externalVariantId === variant.externalVariantId)) existing.variants.push(variant);
      for (const u of imagesOf(r, m)) if (!existing.imageUrls.includes(u)) existing.imageUrls.push(u);
      existing.sellPriceCents = Math.min(existing.sellPriceCents, costCents);
      continue;
    }
    const p: SupplierProductDetail = {
      externalId: groupKey || id,
      title,
      description: m.descriptionField ? r[m.descriptionField] ?? "" : "",
      imageUrls: imagesOf(r, m),
      category: m.categoryField ? r[m.categoryField] || undefined : undefined,
      brand: m.brandField ? r[m.brandField] || undefined : undefined,
      sellPriceCents: costCents,
      variants: [variant],
      restricted: m.restrictedField ? truthy(r[m.restrictedField]) : false,
      recalled: m.recalledField ? truthy(r[m.recalledField]) : false,
      compliance: complianceOf(r, m),
    };
    if (groupKey) byGroup.set(groupKey, p);
    products.push(p);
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
    // Feeds rarely include freight. Only an owner-entered flat estimate is used; otherwise no quote is given.
    if (this.mapping.shippingUsd && this.mapping.shippingUsd > 0) {
      return [{ method: "Flat estimate (owner-entered)", costCents: Math.round(this.mapping.shippingUsd * 100), maxDays: this.mapping.deliveryDaysMax }];
    }
    return [];
  }

  /** Cursor = row offset into the parsed feed. A restarted process re-downloads the file and continues from the offset. */
  async listCatalogPage(cursor: string | null, pageSize: number): Promise<CatalogPage> {
    const all = await this.ensure();
    const off = cursor ? Number(cursor) : 0;
    if (!Number.isInteger(off) || off < 0) throw new SupplierError("invalid feed cursor", this.code, false);
    const items = all.slice(off, off + pageSize);
    return { items, nextCursor: off + items.length >= all.length ? null : String(off + items.length) };
  }

  async probeConnection(): Promise<ConnectionProbe> {
    try {
      const products = await this.load();
      return products.length > 0
        ? { ok: true, message: `Feed readable: ${products.length} valid products` }
        : { ok: false, message: "Feed read but no valid products found; check the field mapping" };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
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
