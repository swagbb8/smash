// Eligibility, safety and dedupe rules applied before any supplier product is published.

export interface EligibilityInput {
  title: string;
  brand?: string;
  imageUrls: string[];
  supplierRestricted?: boolean;
  supplierRecalled?: boolean;
  stock: number;
  costCents: number;
  retailCents: number;
  minProfitCents: number;
  netProfitCents: number;
  deliveryMaxDays?: number;
  maxDeliveryDays: number;
}

export type EligibilityResult = { eligible: true } | { eligible: false; reasons: string[] };

// Terms that signal counterfeit / unlicensed goods. Matching is conservative: flagged items are excluded for review.
const COUNTERFEIT_TERMS = [
  "replica", "fake", "knockoff", "knock-off", "counterfeit", "copy of", "1:1 ", "aaa quality",
];

// Categories that are restricted for dropshipping in most markets. Extend as needed.
const RESTRICTED_TERMS = [
  "weapon", "firearm", "gun ", "ammo", "knife", "switchblade", "vape", "e-cigarette", "nicotine",
  "cbd", "thc", "drug", "prescription", "medical device", "lithium battery", "pesticide", "alcohol",
];

const PROTECTED_BRAND_TERMS = ["nike", "adidas", "apple", "disney", "pokemon", "lego", "rolex", "gucci"];

export function evaluateEligibility(i: EligibilityInput): EligibilityResult {
  const reasons: string[] = [];
  const t = ` ${i.title.toLowerCase()} `;
  if (COUNTERFEIT_TERMS.some((w) => t.includes(w))) reasons.push("possible counterfeit (title terms)");
  if (RESTRICTED_TERMS.some((w) => t.includes(w))) reasons.push("restricted category term");
  if (PROTECTED_BRAND_TERMS.some((w) => t.includes(w)) && !i.brand) reasons.push("protected brand name without brand authorisation");
  if (i.supplierRestricted) reasons.push("supplier flagged restricted");
  if (i.supplierRecalled) reasons.push("supplier or regulator flagged recall");
  if (i.imageUrls.length === 0) reasons.push("no authorised product image");
  if (i.stock <= 0) reasons.push("out of stock");
  if (i.deliveryMaxDays !== undefined && i.deliveryMaxDays > i.maxDeliveryDays) reasons.push("delivery too slow");
  if (i.retailCents <= i.costCents) reasons.push("retail price not above cost");
  if (i.netProfitCents < i.minProfitCents) reasons.push("net profit below minimum");
  return reasons.length === 0 ? { eligible: true } : { eligible: false, reasons };
}

const STOP = new Set(["the", "a", "an", "for", "with", "and", "of", "in", "to", "new", "hot", "sale", "2024", "2025", "2026"]);

/** Stable fingerprint: lowercase, strip punctuation, drop stopwords, sort tokens, keep brand. */
export function dedupeKey(title: string, brand?: string): string {
  const tokens = title
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !STOP.has(w));
  const uniq = [...new Set(tokens)].sort();
  const b = brand ? brand.toLowerCase().replace(/[^a-z0-9]+/g, "") : "";
  return `${b}|${uniq.join(" ")}`;
}

// Size tokens: "12oz", "500ml", "2lb", "2pack", and apparel sizes XS to XXXL.
const SIZE_TOKEN = /^(\d+(oz|ml|g|kg|lb|lbs|cm|mm|in|inch|pcs|pack)|xxs|xs|s|m|l|xl|xxl|xxxl)$/;

/**
 * Jaccard similarity on token sets, for near-duplicate detection between supplier listings.
 * Size is a hard gate: titles whose size tokens differ (including a size on one side only) score 0.
 * A 12oz mug and a 16oz mug share 3 of 5 tokens (0.6), so a plain Jaccard score would merge them.
 */
export function titleSimilarity(a: string, b: string): number {
  // "12 oz" and "12oz" must tokenise identically, so join number+unit pairs first.
  const norm = (s: string) => s.toLowerCase().replace(/(\d+)\s+(oz|ml|g|kg|lb|lbs|cm|mm|in|inch|pcs|pack)\b/g, "$1$2");
  const tok = (s: string) => new Set(norm(s).replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w && !STOP.has(w)));
  const A = tok(a), B = tok(b);
  const sizesOf = (set: Set<string>) => [...set].filter((w) => SIZE_TOKEN.test(w)).sort().join(",");
  if (sizesOf(A) !== sizesOf(B)) return 0;
  if (A.size === 0 && B.size === 0) return 1;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter);
}
