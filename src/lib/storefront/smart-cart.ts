// Smart Cart: checks the items already in a cart and suggests real, deterministic improvements.
//   - cheaper look-alikes (same category, very similar title, not slower to arrive)
//   - faster look-alikes (arrive at least 3 days sooner for at most 10% more)
//   - duplicates (the same product twice, or two near-identical items)
//   - missing pieces of a project the cart is clearly building (Build Mode templates)
// No AI and no guesses: every suggestion is a live, sellable product with a known price, and swaps are offered only
// when neither item has options (size, colour) that the customer would have to choose again.
import { Prisma, type PrismaClient } from "@prisma/client";
import { sellableProductSql } from "./visibility";
import { PROJECTS, candidates, type Candidate, type ProjectTemplate } from "../build/projects";

export type SmartLine = {
  variantId: string; productId: string; title: string; quantity: number; unitPriceCents: number;
  categoryId: string | null; deliveryDaysMax: number | null; supplierId: string | null; variantCount: number;
};
export type Alternative = {
  productId: string; slug: string; title: string; image: string; variantId: string; priceCents: number;
  deliveryDaysMax: number | null; supplierId: string | null; variantCount: number; similarity: number;
  /** "look-alike": nearly the same title. "same-type": the same kind of product (e.g. both yoga mats), named in `type`. */
  match: "look-alike" | "same-type"; type?: string;
};
export type Suggestion =
  | { kind: "cheaper"; line: SmartLine; alt: Alternative; saveCents: number; swappable: boolean }
  | { kind: "faster"; line: SmartLine; alt: Alternative; daysSooner: number; extraCents: number; swappable: boolean }
  | { kind: "duplicate"; a: SmartLine; b: SmartLine; same: boolean }
  | { kind: "complete"; project: { key: string; title: string }; role: string; pick: Candidate };
export type SmartCartReport = { suggestions: Suggestion[]; suppliers: number; checkedLines: number; saveAllCents: number };

const STOP = new Set([
  "the", "and", "for", "with", "new", "hot", "sale", "best", "high", "quality", "premium", "style", "fashion", "free", "shipping",
  "pcs", "piece", "pieces", "set", "kit", "home", "men", "women", "mens", "womens", "unisex", "adult", "kids", "portable", "multi",
  "multifunctional", "multifunction", "creative", "simple", "cute", "large", "small", "mini", "big", "1pc", "1pcs", "2pcs", "upgrade",
  "upgraded", "durable", "household", "outdoor", "indoor", "professional", "suitable", "from", "that", "this", "your", "you",
]);

/** Distinctive words of a product title (lowercase, no filler words or bare numbers). */
export function titleTokens(title: string): string[] {
  const words = title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9 ]+/g, " ").split(/\s+/);
  return [...new Set(words.filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w)).map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w)))];
}

/** How alike two titles are: shared distinctive words over all distinctive words (0 to 1). */
export function similarity(a: string, b: string): number {
  const x = new Set(titleTokens(a)), y = new Set(titleTokens(b));
  if (!x.size || !y.size) return 0;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return shared / (x.size + y.size - shared);
}

export const LOOK_ALIKE = 0.5;

/** Product types from the Build Mode templates: multi-word names (or long single words), with their exclusions. */
const TYPES: { name: string; re: RegExp; exclude: RegExp | null }[] = (() => {
  const out = new Map<string, { name: string; re: RegExp; exclude: RegExp | null }>();
  for (const p of PROJECTS) for (const slot of p.slots) for (const ph of slot.phrases) {
    const name = ph.toLowerCase().trim();
    if (!(name.includes(" ") || name.length >= 7) || out.has(name)) continue;
    out.set(name, { name, re: new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}s?\\b`, "i"), exclude: slot.exclude?.length ? new RegExp(`\\b(${slot.exclude.join("|")})`, "i") : null });
  }
  return [...out.values()];
})();

/** The kind of product a title names (e.g. "yoga mat"), if it is one of the known types. */
export function productType(title: string): string | null {
  const t = TYPES.find((x) => x.re.test(title) && !(x.exclude && x.exclude.test(title)));
  return t?.name ?? null;
}
const DUPLICATE = 0.75;
const days = (d: number | null) => d ?? 99;

/** Cheapest look-alike worth switching to: at least $1 and 5% less, and no more than 3 days slower. */
export function pickCheaper(line: SmartLine, alts: Alternative[]): Alternative | null {
  const minSave = Math.max(100, Math.round(line.unitPriceCents * 0.05));
  const ok = alts.filter((a) => a.productId !== line.productId && (a.similarity >= LOOK_ALIKE || a.match === "same-type")
    && line.unitPriceCents - a.priceCents >= minSave && days(a.deliveryDaysMax) <= days(line.deliveryDaysMax) + 3);
  // A near-identical item beats a merely same-type one; then the lowest price.
  const rank = (a: Alternative) => (a.match === "look-alike" ? 0 : 1);
  return ok.sort((a, b) => rank(a) - rank(b) || a.priceCents - b.priceCents || b.similarity - a.similarity)[0] ?? null;
}

/** Fastest look-alike worth switching to: known delivery at least 3 days sooner, for at most 10% more. */
export function pickFaster(line: SmartLine, alts: Alternative[]): Alternative | null {
  if (line.deliveryDaysMax == null) return null;
  const ok = alts.filter((a) => a.productId !== line.productId && (a.similarity >= LOOK_ALIKE || a.match === "same-type") && a.deliveryDaysMax != null
    && a.deliveryDaysMax <= line.deliveryDaysMax! - 3 && a.priceCents <= Math.round(line.unitPriceCents * 1.1));
  return ok.sort((a, b) => a.deliveryDaysMax! - b.deliveryDaysMax! || a.priceCents - b.priceCents)[0] ?? null;
}

export function findDuplicates(lines: SmartLine[]): Extract<Suggestion, { kind: "duplicate" }>[] {
  const out: Extract<Suggestion, { kind: "duplicate" }>[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
    const a = lines[i], b = lines[j];
    if (seen.has(a.variantId) || seen.has(b.variantId)) continue;
    const same = a.productId === b.productId;
    if (same || (a.categoryId != null && a.categoryId === b.categoryId && similarity(a.title, b.title) >= DUPLICATE)) {
      out.push({ kind: "duplicate", a, b, same });
      seen.add(a.variantId); seen.add(b.variantId);
    }
  }
  return out;
}

const wordRe = (phrases: string[]) => new RegExp(`\\b(${phrases.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`, "i");

/** The project the cart is most clearly building (two of its pieces, or its main piece), and the required pieces it lacks. */
export function projectGaps(lines: SmartLine[], projects: ProjectTemplate[] = PROJECTS): { project: ProjectTemplate; missing: string[] } | null {
  let best: { project: ProjectTemplate; missing: string[]; score: number } | null = null;
  for (const p of projects) {
    const matched = p.slots.filter((s) => lines.some((l) => wordRe(s.phrases).test(l.title) && !(s.exclude?.length && wordRe(s.exclude).test(l.title))));
    const main = [...p.slots].sort((a, b) => b.weight - a.weight)[0];
    if (matched.length < 2 && !matched.includes(main)) continue;
    const missing = p.slots.filter((s) => s.required && !matched.includes(s)).map((s) => s.role);
    if (!missing.length) continue;
    const score = matched.length * 10 + matched.reduce((n, s) => n + s.weight, 0) / 100;
    if (!best || score > best.score) best = { project: p, missing, score };
  }
  return best ? { project: best.project, missing: best.missing } : null;
}

export async function loadSmartLines(db: PrismaClient, cartId: string): Promise<SmartLine[]> {
  return db.$queryRaw<SmartLine[]>(Prisma.sql`
    SELECT ci."variantId", p."id" AS "productId", p."title", ci."quantity", v."priceCents" AS "unitPriceCents", p."categoryId",
      l."deliveryDaysMax", l."supplierId",
      (SELECT count(*)::int FROM "Variant" v2 WHERE v2."productId" = p."id" AND v2."available") AS "variantCount"
    FROM "CartItem" ci
    JOIN "Variant" v ON v."id" = ci."variantId" AND v."available"
    JOIN "Product" p ON p."id" = v."productId"
    LEFT JOIN LATERAL (SELECT sl."deliveryDaysMax", sl."supplierId" FROM "SupplierListing" sl
      WHERE sl."productId" = p."id" AND sl."status" = 'PUBLISHED' ORDER BY sl."deliveryDaysMax" ASC NULLS LAST LIMIT 1) l ON true
    WHERE ci."cartId" = ${cartId} AND ${sellableProductSql()}
    ORDER BY ci."id" ASC`);
}

/** Sellable products in the same category whose titles share the line's distinctive words. */
async function lookAlikes(db: PrismaClient, line: SmartLine): Promise<Alternative[]> {
  if (!line.categoryId) return [];
  const words = titleTokens(line.title).sort((a, b) => b.length - a.length).slice(0, 5);
  const type = productType(line.title);
  if (words.length < 2 && !type) return [];
  const pattern = `\\m(${[...words, ...(type ? [type] : [])].join("|")})\\M`;
  const rows = await db.$queryRaw<Omit<Alternative, "similarity">[]>(Prisma.sql`
    SELECT p."id" AS "productId", p."slug", p."title", p."imageUrls"[1] AS "image", v."id" AS "variantId", v."priceCents",
      l."deliveryDaysMax", l."supplierId",
      (SELECT count(*)::int FROM "Variant" v2 WHERE v2."productId" = p."id" AND v2."available") AS "variantCount"
    FROM "Product" p
    JOIN LATERAL (SELECT v."id", v."priceCents" FROM "Variant" v WHERE v."productId" = p."id" AND v."available" ORDER BY v."priceCents" ASC LIMIT 1) v ON true
    LEFT JOIN LATERAL (SELECT sl."deliveryDaysMax", sl."supplierId" FROM "SupplierListing" sl
      WHERE sl."productId" = p."id" AND sl."status" = 'PUBLISHED' ORDER BY sl."deliveryDaysMax" ASC NULLS LAST LIMIT 1) l ON true
    WHERE ${sellableProductSql()} AND p."id" <> ${line.productId} AND p."categoryId" = ${line.categoryId}
      AND p."imageUrls"[1] LIKE 'https://%' AND p."title" ~* ${pattern}
    ORDER BY ${type ? Prisma.sql`(p."title" ~* ${`\\m${type}`}) DESC,` : Prisma.empty} v."priceCents" ASC
    LIMIT 60`);
  return rows.map((r): Alternative => {
    const sim = similarity(line.title, r.title);
    const sameType = type != null && productType(r.title) === type;
    return { ...r, similarity: sim, match: sim >= LOOK_ALIKE ? "look-alike" : "same-type", ...(sameType ? { type } : {}) };
  }).filter((r) => r.similarity >= LOOK_ALIKE || r.type != null);
}

const MAX_LINES = 8;

/** One-tap "swap all" only takes near-identical items; a different item of the same type is the customer's call. */
export function inBulk(s: Suggestion): s is Extract<Suggestion, { kind: "cheaper" | "faster" }> {
  return (s.kind === "cheaper" || s.kind === "faster") && s.swappable && s.alt.match === "look-alike";
}

export async function analyzeCart(db: PrismaClient, cartId: string | null): Promise<SmartCartReport> {
  const empty: SmartCartReport = { suggestions: [], suppliers: 0, checkedLines: 0, saveAllCents: 0 };
  if (!cartId) return empty;
  const lines = await loadSmartLines(db, cartId);
  if (!lines.length) return empty;
  const suggestions: Suggestion[] = [...findDuplicates(lines)];
  const inCart = new Set(lines.map((l) => l.productId));
  for (const line of lines.slice(0, MAX_LINES)) {
    const alts = (await lookAlikes(db, line)).filter((a) => !inCart.has(a.productId));
    const swappable = (a: Alternative) => a.variantCount === 1 && line.variantCount === 1;
    const cheap = pickCheaper(line, alts);
    if (cheap) suggestions.push({ kind: "cheaper", line, alt: cheap, saveCents: (line.unitPriceCents - cheap.priceCents) * line.quantity, swappable: swappable(cheap) });
    const fast = pickFaster(line, alts);
    if (fast && fast.productId !== cheap?.productId) {
      suggestions.push({ kind: "faster", line, alt: fast, daysSooner: line.deliveryDaysMax! - fast.deliveryDaysMax!, extraCents: Math.max(0, fast.priceCents - line.unitPriceCents) * line.quantity, swappable: swappable(fast) });
    }
  }
  const gap = projectGaps(lines);
  if (gap) {
    for (const role of gap.missing.slice(0, 3)) {
      const slot = gap.project.slots.find((s) => s.role === role)!;
      const pick = (await candidates(db, slot, gap.project.departments, 6)).find((c) => !inCart.has(c.productId));
      if (pick) suggestions.push({ kind: "complete", project: { key: gap.project.key, title: gap.project.title }, role, pick });
    }
  }
  const suppliers = new Set(lines.map((l) => l.supplierId).filter(Boolean)).size;
  const saveAllCents = suggestions.reduce((n, s) => n + (inBulk(s) && s.kind === "cheaper" ? s.saveCents : 0), 0);
  return { suggestions, suppliers, checkedLines: Math.min(lines.length, MAX_LINES), saveAllCents };
}
