import type { PrismaClient } from "@prisma/client";
import { normaliseBrandKey } from "../attributes";
import type { NormalisedNotice } from "./sources";

export interface ProductMatch { productId: string; confidence: "HIGH" | "MEDIUM" | "LOW"; matchedOn: ("UPC" | "BRAND" | "TITLE")[] }

const STOP = new Set(["the", "a", "an", "and", "of", "for", "with", "in", "to", "by", "on", "or", "all", "net", "wt", "oz", "lb", "lbs", "pack", "ct", "count", "size", "sizes", "item", "case", "upc", "best", "date", "lot", "code", "sold", "recalls", "recall", "due", "risk", "product", "products", "new", "set", "kit", "color", "colors", "model", "models", "units", "unit", "inc", "llc", "corp", "co", "ltd", "company", "brand", "from", "that", "this", "are", "has", "have", "may"]);
const GENERIC = new Set(["portable", "premium", "classic", "everyday", "compact", "minimal", "soft", "heavy", "duty", "standard", "large", "small", "mini", "pro", "plus", "sandbox"]);

const stem = (t: string) => (t.length > 4 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t);
export function tokens(text: string): string[] {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").split(/\s+/).filter((t) => t.length >= 3 && !STOP.has(t)).map(stem);
}
const distinctive = (ts: string[]) => ts.filter((t) => !GENERIC.has(t));

/** Candidate brand keys from the firm name and the first words of the notice text (1 to 3 word runs, joined). */
export function brandCandidates(n: NormalisedNotice): string[] {
  const keys = new Set<string>();
  const firm = (n.firm ?? "").replace(/,?\s+(?:inc|llc|corp|corporation|co|ltd|limited|company|foods?)\.?\b/gi, " ");
  const sources = [firm, n.title, n.productText.slice(0, 400)];
  for (const s of sources) {
    const words = s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean);
    for (let i = 0; i < words.length; i++) {
      for (let len = 1; len <= 3 && i + len <= words.length; len++) {
        const run = words.slice(i, i + len);
        if (run.length === 1 && (STOP.has(run[0]) || run[0].length < 4)) continue;
        if (STOP.has(run[0]) || STOP.has(run[run.length - 1])) continue;
        const k = run.join("");
        if (k.length >= 4) keys.add(k);
      }
    }
  }
  return [...keys].slice(0, 400);
}

export function upcMatches(productUpc: string, noticeDigits: string): boolean {
  const a = productUpc.replace(/^0+/, ""), b = noticeDigits.replace(/^0+/, "");
  if (a.length < 8 || b.length < 8) return false;
  return a === b || (b.length >= 10 && a.includes(b)) || (a.length >= 10 && b.includes(a));
}

function overlap(productTitle: string, productBrand: string | null, noticeTokens: Set<string>): { shared: number; jaccard: number } {
  const brandTokens = new Set(tokens(productBrand ?? ""));
  const pt = new Set(distinctive(tokens(productTitle)).filter((t) => !brandTokens.has(t)));
  let shared = 0;
  for (const t of pt) if (noticeTokens.has(t)) shared++;
  const union = pt.size + noticeTokens.size - shared;
  return { shared, jaccard: union === 0 ? 0 : shared / union };
}

/**
 * Finds catalogue products that a notice may refer to. UPC match is HIGH. Brand plus product-name overlap is HIGH
 * (2+ shared distinctive words) or MEDIUM (1). Brand alone is LOW (flagged, not quarantined). Title-only matches need
 * strong overlap. Candidate lookups use indexes (upc, brandKey, full-text), never a full catalogue scan.
 */
export async function matchNotice(db: PrismaClient, n: NormalisedNotice): Promise<ProductMatch[]> {
  const found = new Map<string, ProductMatch>();
  const put = (m: ProductMatch) => {
    const cur = found.get(m.productId);
    const rank = { HIGH: 3, MEDIUM: 2, LOW: 1 };
    if (!cur) return void found.set(m.productId, m);
    found.set(m.productId, { productId: m.productId, confidence: rank[m.confidence] > rank[cur.confidence] ? m.confidence : cur.confidence, matchedOn: [...new Set([...cur.matchedOn, ...m.matchedOn])] });
  };
  const noticeTokens = new Set(distinctive(tokens(`${n.title} ${n.productText.slice(0, 600)}`)));

  // UPC
  for (const digits of n.upcs) {
    const rows = await db.product.findMany({
      where: { OR: [{ upc: digits }, { upc: digits.replace(/^0+/, "") }, ...(digits.length >= 10 ? [{ upc: { contains: digits.replace(/^0+/, "") } }] : [])] },
      select: { id: true, upc: true },
      take: 50,
    });
    for (const r of rows) if (r.upc && upcMatches(r.upc, digits)) put({ productId: r.id, confidence: "HIGH", matchedOn: ["UPC"] });
  }

  // Brand (+ title overlap)
  const keys = brandCandidates(n);
  if (keys.length) {
    const rows = await db.product.findMany({ where: { brandKey: { in: keys } }, select: { id: true, title: true, brand: true }, take: 500 });
    for (const r of rows) {
      const { shared } = overlap(r.title, r.brand, noticeTokens);
      if (shared >= 2) put({ productId: r.id, confidence: "HIGH", matchedOn: ["BRAND", "TITLE"] });
      else if (shared === 1) put({ productId: r.id, confidence: "MEDIUM", matchedOn: ["BRAND", "TITLE"] });
      else put({ productId: r.id, confidence: "LOW", matchedOn: ["BRAND"] });
    }
  }

  // Title only: the notice's product-name lines (first four lines of its product text). Full-text candidates come from the
  // three longest distinctive words of the first two lines, then each candidate is scored against the best-matching line.
  const lines = n.productText.split("\n").map((l) => l.slice(0, 200)).filter((l) => l.trim()).slice(0, 4).map((l) => new Set(distinctive(tokens(l))));
  const probe = [...new Set(lines.slice(0, 2).flatMap((l) => [...l]))].filter((t) => /^[a-z0-9]+$/.test(t)).sort((a, b) => b.length - a.length).slice(0, 3);
  if (probe.length >= 2) {
    const q = probe.map((t) => `${t}:*`).join(" | ");
    const rows = await db.$queryRaw<{ id: string; title: string; brand: string | null }[]>`
      SELECT "id", "title", "brand" FROM "Product" WHERE "searchVector" @@ to_tsquery('simple', ${q}) LIMIT 200`;
    for (const r of rows) {
      const pt = new Set(distinctive(tokens(r.title)));
      let best = { shared: 0, jaccard: 0 };
      for (const line of lines) {
        let shared = 0;
        for (const t of pt) if (line.has(t)) shared++;
        const union = pt.size + line.size - shared;
        const jaccard = union === 0 ? 0 : shared / union;
        if (jaccard > best.jaccard) best = { shared, jaccard };
      }
      if (best.shared >= 3 && best.jaccard >= 0.6) put({ productId: r.id, confidence: "HIGH", matchedOn: ["TITLE"] });
      else if (best.shared >= 3 && best.jaccard >= 0.4) put({ productId: r.id, confidence: "MEDIUM", matchedOn: ["TITLE"] });
    }
  }
  void normaliseBrandKey;
  return [...found.values()];
}
