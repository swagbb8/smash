// Ingestible gate. Food, supplement, energy-drink and pet-food products must carry the data below before they can
// be sold. A failed check holds the product in the admin review queue; it is never sellable while held.
// Policy numbers here are owner policy defaults, not legal thresholds (see docs/compliance/OWNER_LEGAL_REVIEW.md).
import type { IngestibleKind } from "../catalog/taxonomy";
import { disclaimerIsAdequate } from "./claims";

export interface IngestibleFacts {
  kind: IngestibleKind;
  ingredients?: string | null;
  allergensDeclared?: boolean;
  allergens?: string[];
  supplementFacts?: unknown;
  factsPanelUrl?: string | null;
  netQuantity?: string | null;
  manufacturer?: string | null;
  importerName?: string | null;
  disclaimerText?: string | null;
  caffeineDeclared?: boolean;
  caffeineMg?: number | null;
  ageReviewed?: boolean;
  ageRestriction?: number | null;
}

export interface GateFailure { code: string; message: string }

/** Owner policy: at or above this caffeine per serving, the listing needs an age restriction of at least 18. */
export const CAFFEINE_AGE_RESTRICT_MG = 150;
export const HIGH_CAFFEINE_MIN_AGE = 18;
/** Kinds whose products must have a reviewed age flag (it may be "none"). */
const AGE_REVIEWED_KINDS: IngestibleKind[] = ["SUPPLEMENT", "ENERGY_DRINK"];

export function hasFactsPanel(f: Pick<IngestibleFacts, "supplementFacts" | "factsPanelUrl">): boolean {
  const sf = f.supplementFacts as { rows?: unknown[] } | null | undefined;
  return (Array.isArray(sf?.rows) && sf.rows.length > 0) || !!f.factsPanelUrl?.trim();
}

export function checkIngestibleGate(f: IngestibleFacts): GateFailure[] {
  const fail: GateFailure[] = [];
  const need = (ok: boolean, code: string, message: string) => { if (!ok) fail.push({ code, message }); };
  const kindName = { FOOD: "food", SUPPLEMENT: "supplement", ENERGY_DRINK: "energy drink", PET_FOOD: "pet food" }[f.kind];

  need(!!f.ingredients && f.ingredients.trim().length >= 3, "ingredients", `${kindName}: ingredient list missing`);
  if (f.kind !== "PET_FOOD") {
    need(!!f.allergensDeclared || (f.allergens?.length ?? 0) > 0, "allergens", `${kindName}: allergen statement missing (declare the allergens, or confirm none)`);
  }
  const panel = f.kind === "SUPPLEMENT" ? "Supplement Facts panel" : f.kind === "PET_FOOD" ? "guaranteed analysis panel" : "Nutrition/Supplement Facts panel";
  need(hasFactsPanel(f), "facts-panel", `${kindName}: ${panel} missing`);
  need(!!f.netQuantity?.trim(), "net-quantity", `${kindName}: net quantity missing`);
  need(!!(f.manufacturer?.trim() || f.importerName?.trim()), "manufacturer", `${kindName}: manufacturer or importer not identified`);

  if (f.kind === "SUPPLEMENT") {
    need(disclaimerIsAdequate(f.disclaimerText), "disclaimer", "supplement: FDA-style disclaimer missing or incomplete");
  }
  if (f.kind === "ENERGY_DRINK") {
    need(!!f.caffeineDeclared && f.caffeineMg !== null && f.caffeineMg !== undefined && f.caffeineMg >= 0, "caffeine", "energy drink: caffeine statement (mg per serving) missing");
  }
  if (AGE_REVIEWED_KINDS.includes(f.kind)) {
    need(!!f.ageReviewed, "age-flag", `${kindName}: age restriction flag has not been reviewed`);
  }
  if ((f.caffeineMg ?? 0) >= CAFFEINE_AGE_RESTRICT_MG) {
    need((f.ageRestriction ?? 0) >= HIGH_CAFFEINE_MIN_AGE, "age-caffeine", `caffeine ${f.caffeineMg} mg per serving needs an age restriction of ${HIGH_CAFFEINE_MIN_AGE}+ (owner policy)`);
  }
  return fail;
}

const KIND_PATTERNS: { kind: IngestibleKind; re: RegExp }[] = [
  { kind: "ENERGY_DRINK", re: /\b(?:energy\s+(?:drink|shot)s?|sports?\s+drinks?|electrolyte\s+drinks?|caffeinated\s+(?:drink|beverage))\b/i },
  { kind: "PET_FOOD", re: /\b(?:dog|cat|puppy|kitten|pet)\s+(?:food|treats?|kibble|chews?\s+(?:edible)|biscuits?)\b|\bpet\s+food\b/i },
  { kind: "SUPPLEMENT", re: /\b(?:dietary\s+supplements?|protein\s+powders?|whey|creatine|pre-?workout|bcaa|amino\s+acids?|multivitamins?|vitamin\s+[a-dek]\b|vitamins?|softgels?|probiotics?|collagen\s+(?:powder|peptides)|fish\s+oil|melatonin|ashwagandha|capsules?\s+(?:per|x)\s*\d|mg\s+per\s+serving|fat\s+burners?)\b/i },
  { kind: "FOOD", re: /\b(?:protein\s+bars?|snacks?|jerky|candy|chocolate|coffee\s+beans?|ground\s+coffee|tea\s+bags?|seasoning|hot\s+sauce|noodles|cereal|granola|cookies|gummies|edible|sauce|spice\s+blend)\b/i },
];

/** Looks at title and description only. Used to catch ingestible products filed under a non-ingestible department. */
export function inferIngestibleKind(title: string, description?: string | null): IngestibleKind | null {
  const t = `${title}\n${description ?? ""}`;
  for (const { kind, re } of KIND_PATTERNS) if (re.test(t)) return kind;
  return null;
}
