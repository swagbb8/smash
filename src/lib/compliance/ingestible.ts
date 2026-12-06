// Publication gate for ingestible products (foods, beverages, supplements, vitamins).
// This does not replace legal review. It stops products that fail the minimum data requirements
// or contain prohibited terms, so they never reach the storefront.

export interface IngestibleRecord {
  title: string;
  category: string;
  ingredients?: string;           // full ingredient list text
  nutritionFactsPresent?: boolean; // supplier provided a Nutrition/Supplement Facts panel
  allergens?: string[];           // explicit list, empty array = verified none
  caffeineMgPerServing?: number | null;
  expirationDate?: string | null;  // ISO date, required for shelf-stable goods
  lotOrBatch?: string | null;      // traceability
  manufacturer?: string;
  countryOfOrigin?: string;
  supplierCertificateOfAnalysis?: boolean; // COA or third-party test available
  recalled?: boolean;
  shipsToStates?: string[];        // restrictions, e.g. some caffeine or alcohol-adjacent items
  description?: string;
}

export type ComplianceResult = { publishable: true; warnings: string[] } | { publishable: false; reasons: string[]; warnings: string[] };

// Hard blocks: never importable, regardless of supplier.
const PROHIBITED = [
  "anabolic", "steroid", "testosterone enanthate", "nandrolone", "trenbolone", "dianabol", "winstrol",
  "sarm", "ostarine", "ligandrol", "rad-140", "andarine", "ibutamoren",
  "dmaa", "2-amino-isoheptane", "ephedra", "ephedrine sulfate", "yohimbe",
  "tianeptine", "kratom", "7-oh", "phenibut", "dnp", "dinitrophenol",
  "prescription only", "unapproved drug", "research chemical", "not for human consumption",
];

// Disease-treatment or unsupported claims. Matching descriptions are blocked for manual review.
const CLAIM_PATTERNS: RegExp[] = [
  /\bcures?\b/i, /\btreats?\s+(?:diabetes|cancer|depression|anxiety|arthritis|covid|infection|disease)/i,
  /\bprevents?\s+(?:disease|cancer|covid|alzheimer)/i, /\bFDA[- ]approved\b/i, /\bclinically\s+proven\b/i,
  /\bguaranteed\s+(?:weight\s+loss|results)\b/i, /\blose\s+\d+\s*(?:lbs|pounds|kg)\b/i, /\breverses?\s+aging\b/i,
];

const CAFFEINE_SERVING_WARN_MG = 200;

export function checkIngestible(r: IngestibleRecord): ComplianceResult {
  const reasons: string[] = [];
  const warnings: string[] = [];
  const text = `${r.title} ${r.description ?? ""} ${r.ingredients ?? ""}`.toLowerCase();

  for (const term of PROHIBITED) {
    if (text.includes(term)) reasons.push(`prohibited substance or category: "${term}"`);
  }
  for (const re of CLAIM_PATTERNS) {
    if (re.test(r.description ?? "") || re.test(r.title)) reasons.push(`unsupported or disease claim: ${re.source}`);
  }
  if (r.recalled) reasons.push("product or lot flagged as recalled");
  if (!r.ingredients || r.ingredients.trim().length < 3) reasons.push("ingredient list missing");
  if (!r.nutritionFactsPresent) reasons.push("nutrition or supplement facts panel missing");
  if (!Array.isArray(r.allergens)) reasons.push("allergen declaration missing (use [] only if verified none)");
  if (r.caffeineMgPerServing === undefined) reasons.push("caffeine content not declared (use null if none)");
  if (!r.expirationDate) reasons.push("expiration date missing");
  else if (new Date(r.expirationDate) <= new Date()) reasons.push("product is expired or expires today");
  if (!r.lotOrBatch) reasons.push("lot or batch number missing (traceability)");
  if (!r.manufacturer) reasons.push("manufacturer not identified");
  if (!r.countryOfOrigin) reasons.push("country of origin missing");

  if (!r.supplierCertificateOfAnalysis) warnings.push("no certificate of analysis or third-party test available");
  if ((r.caffeineMgPerServing ?? 0) >= CAFFEINE_SERVING_WARN_MG) warnings.push(`high caffeine per serving (${r.caffeineMgPerServing} mg): show caffeine warning and restrict to adults`);
  if (r.shipsToStates && r.shipsToStates.length === 0) reasons.push("no shipping states allowed");

  return reasons.length === 0 ? { publishable: true, warnings } : { publishable: false, reasons, warnings };
}

export const INGESTIBLE_CATEGORIES = [
  "Protein Powders & Creatine", "Pre-Workout", "Workout Supplements", "Vitamins & Wellness",
  "Energy & Sports Drinks", "Protein Bars & Snacks", "Groceries", "Beverages",
] as const;

export function isIngestibleCategory(c: string): boolean {
  return (INGESTIBLE_CATEGORIES as readonly string[]).includes(c);
}
