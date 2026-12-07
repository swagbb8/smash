// Recall feeds. Endpoints and fields were checked against the official documentation on 2026-12-06:
//  - openFDA enforcement: https://api.fda.gov/{food|drug|device}/enforcement.json, search=report_date:[YYYYMMDD+TO+YYYYMMDD],
//    limit, skip (docs: open.fda.gov/apis/*/enforcement/example-api-queries). Rate limit without key 240/min and 1,000/day
//    per IP; with a free key 120,000/day (open.fda.gov/apis/authentication). The key is sent as HTTP basic-auth username.
//  - CPSC: https://www.saferproducts.gov/RestWebServices/Recall?format=json&RecallDateStart=YYYY-MM-DD
//    (CPSC Recalls Retrieval Web Services Programmer's Guide v1.3, 2017-10-31).
// Tests use recorded responses (src/lib/compliance/__fixtures__); the one live read-only call per endpoint made while
// building is recorded in docs/compliance/RECALLS.md. The skip/limit maximums are not stated on the pages read, so
// page size 100 and a page cap are used.
export type RecallSource = "OPENFDA_FOOD" | "OPENFDA_DRUG" | "OPENFDA_DEVICE" | "CPSC";
export const RECALL_SOURCES: RecallSource[] = ["OPENFDA_FOOD", "OPENFDA_DRUG", "OPENFDA_DEVICE", "CPSC"];

export interface NormalisedNotice {
  source: RecallSource;
  externalId: string;
  title: string;
  firm: string | null;
  productText: string;
  reason: string;
  classification: string | null;
  status: string | null;
  upcs: string[];
  url: string | null;
  recalledAt: Date | null;
  raw: unknown;
}

export type FetchFn = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; ok: boolean; json(): Promise<unknown> }>;

const FDA_PATH: Record<string, string> = { OPENFDA_FOOD: "food", OPENFDA_DRUG: "drug", OPENFDA_DEVICE: "device" };

const ymd = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, "");
const iso = (d: Date) => d.toISOString().slice(0, 10);

export function openFdaUrl(source: RecallSource, from: Date, to: Date, skip: number, limit: number): string {
  // Built by hand: URLSearchParams would encode the "+" and brackets that the openFDA range syntax uses.
  return `https://api.fda.gov/${FDA_PATH[source]}/enforcement.json?search=report_date:[${ymd(from)}+TO+${ymd(to)}]&limit=${limit}&skip=${skip}`;
}
export function cpscUrl(from: Date): string {
  return `https://www.saferproducts.gov/RestWebServices/Recall?format=json&RecallDateStart=${iso(from)}`;
}

/** UPC-like digit runs (10 to 14 digits, spaces/hyphens allowed inside) found in free text. */
export function extractUpcs(text: string): string[] {
  const out = new Set<string>();
  const valid = (d: string) => d.length >= 10 && d.length <= 14;
  // After a UPC/GTIN label, groups separated by one space or hyphen may form one code ("77343 19271"). The label's
  // groups are tried as prefixes, so "UPC 041220708413 365 ORGANIC" yields the 12-digit code and not a merged run.
  for (const m of text.matchAll(/(?:UPC|GTIN|EAN|barcode)[^0-9]{0,12}((?:\d+[ -]){0,3}\d+)/gi)) {
    const groups = m[1].split(/[ -]/);
    let acc = "";
    for (const g of groups) { acc += g; if (valid(acc)) out.add(acc); }
  }
  for (const m of text.matchAll(/(?<![0-9])(\d{12,14})(?![0-9])/g)) out.add(m[1]);
  return [...out];
}

type Rec = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : "");

function fdaDate(v: unknown): Date | null {
  const s = str(v);
  return /^\d{8}$/.test(s) ? new Date(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T00:00:00Z`) : null;
}

export function parseOpenFda(source: RecallSource, body: unknown): NormalisedNotice[] {
  const results = (body as { results?: Rec[] } | null)?.results;
  if (!Array.isArray(results)) return [];
  const out: NormalisedNotice[] = [];
  for (const r of results) {
    const id = str(r.recall_number);
    if (!id) continue;
    const productText = str(r.product_description);
    out.push({
      source, externalId: id, title: productText.slice(0, 200) || id, firm: str(r.recalling_firm) || null,
      productText: `${productText}\n${str(r.code_info)}`.trim(), reason: str(r.reason_for_recall),
      classification: str(r.classification) || null, status: str(r.status) || null,
      upcs: extractUpcs(`${productText}\n${str(r.code_info)}\n${str(r.more_code_info)}`),
      url: null,
      recalledAt: fdaDate(r.report_date) ?? fdaDate(r.recall_initiation_date), raw: r,
    });
  }
  return out;
}

export function parseCpsc(body: unknown): NormalisedNotice[] {
  if (!Array.isArray(body)) return [];
  const names = (v: unknown, key = "Name") => (Array.isArray(v) ? v.map((x) => str((x as Rec)[key])).filter(Boolean) : []);
  const out: NormalisedNotice[] = [];
  for (const r of body as Rec[]) {
    const id = str(r.RecallNumber) || String(r.RecallID ?? "");
    if (!id) continue;
    const products = Array.isArray(r.Products) ? (r.Products as Rec[]) : [];
    const productText = [...products.map((p) => `${str(p.Name)} ${str(p.Description)} ${str(p.Model)}`.trim()), str(r.Description)].filter(Boolean).join("\n");
    const firms = [...names(r.Manufacturers), ...names(r.Importers), ...names(r.Distributors)];
    const upcs = Array.isArray(r.ProductUPCs) ? (r.ProductUPCs as Rec[]).map((u) => str(u.UPC).replace(/\D/g, "")).filter((d) => d.length >= 10) : [];
    const date = str(r.RecallDate);
    out.push({
      source: "CPSC", externalId: id, title: str(r.Title), firm: firms[0] ?? null, productText,
      reason: names(r.Hazards).join("; "), classification: null, status: null,
      upcs: [...new Set([...upcs, ...extractUpcs(productText)])], url: str(r.URL) || null,
      recalledAt: date ? new Date(date.length === 10 ? `${date}T00:00:00Z` : `${date}Z`) : null, raw: r,
    });
  }
  return out;
}

export interface FetchOptions { fetchFn: FetchFn; from: Date; to: Date; apiKey?: string; pageSize?: number; maxPages?: number }

/** One feed, all pages. openFDA answers HTTP 404 NOT_FOUND when nothing matches; that means an empty result, not an error. */
export async function fetchNotices(source: RecallSource, o: FetchOptions): Promise<NormalisedNotice[]> {
  if (source === "CPSC") {
    const res = await o.fetchFn(cpscUrl(o.from), { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`CPSC returned HTTP ${res.status}`);
    return parseCpsc(await res.json());
  }
  const limit = o.pageSize ?? 100;
  const headers: Record<string, string> = {};
  if (o.apiKey) headers.Authorization = `Basic ${Buffer.from(`${o.apiKey}:`).toString("base64")}`;
  const all: NormalisedNotice[] = [];
  for (let page = 0; page < (o.maxPages ?? 20); page++) {
    const res = await o.fetchFn(openFdaUrl(source, o.from, o.to, page * limit, limit), { headers, signal: AbortSignal.timeout(60_000) });
    if (res.status === 404) break;
    if (!res.ok) throw new Error(`openFDA ${source} returned HTTP ${res.status}`);
    const body = await res.json();
    const batch = parseOpenFda(source, body);
    all.push(...batch);
    const total = (body as { meta?: { results?: { total?: number } } })?.meta?.results?.total ?? 0;
    if (batch.length < limit || all.length >= total) break;
  }
  return all;
}
