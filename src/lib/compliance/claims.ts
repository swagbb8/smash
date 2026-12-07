// Claims filter. Structure/function wording is the supplier's business; disease claims are not allowed on a
// product page. These are engineering patterns, not a legal determination (see docs/compliance/OWNER_LEGAL_REVIEW.md).

const DISEASES = "cancer|tumou?rs?|diabetes|diabetic|hypertension|high blood pressure|heart disease|cardiovascular disease|alzheimer'?s?|dementia|arthritis|depression|anxiety disorder|adhd|autism|covid(?:-19)?|coronavirus|influenza|infections?|hiv|aids|herpes|parkinson'?s?|asthma|copd|obesity|insomnia|migraines?|erectile dysfunction|high cholesterol|osteoporosis|epilepsy|thyroid disease|crohn'?s|ibs|lupus|hepatitis|stroke";
const VERBS = "cures?|cured|curing|treats?|treating|treated|prevents?|preventing|heals?|healing|reverses?|reversing|mitigates?|fights?|combats?|lowers?|eliminates?|kills?|protects? against|diagnoses|diagnose|relieves?|reduces? risk of";

export interface ClaimHit { pattern: string; excerpt: string }

const PATTERNS: { id: string; re: RegExp }[] = [
  { id: "disease-claim", re: new RegExp(`\\b(?:${VERBS})\\b[^.!?\\n]{0,40}?\\b(?:${DISEASES})\\b`, "i") },
  { id: "disease-claim", re: new RegExp(`\\b(?:${DISEASES})\\b[^.!?\\n]{0,20}?\\b(?:cure|treatment|remedy)\\b`, "i") },
  { id: "standalone-cure", re: /\b(?:miracle|natural|instant)\s+cure\b|\bcure[- ]all\b|\bcures\s+(?:everything|all)\b/i },
  { id: "fda-approved", re: /\bFDA[- ]?(?:approved|cleared|certified)\b/i },
  { id: "clinically-proven", re: /\b(?:clinically|scientifically|medically)\s+proven\b/i },
  { id: "guaranteed-results", re: /\bguaranteed\s+(?:weight\s*loss|results|to\s+(?:cure|work|lose))\b/i },
  { id: "weight-loss-quantity", re: /\blose\s+\d+\s*(?:-\s*\d+\s*)?(?:lbs?|pounds|kg|kilos)\b/i },
  { id: "no-effort-claim", re: /\b(?:no\s+diet\s+or\s+exercise|without\s+(?:diet|exercise)|burns?\s+fat\s+while\s+you\s+sleep)\b/i },
  { id: "replaces-medication", re: /\b(?:replaces?|alternative\s+to|instead\s+of)\s+(?:your\s+)?(?:medication|prescription|insulin|statins?)\b/i },
];

export function findDisallowedClaims(text: string | null | undefined): ClaimHit[] {
  if (!text) return [];
  const hits: ClaimHit[] = [];
  for (const { id, re } of PATTERNS) {
    const m = re.exec(text);
    if (m) hits.push({ pattern: id, excerpt: m[0].slice(0, 80) });
  }
  return hits;
}

/** Removes every sentence containing a disallowed claim. Used for display so a held description is never shown raw. */
export function stripClaims(text: string): { text: string; removed: string[] } {
  const parts = text.split(/(?<=[.!?])\s+|\n+/);
  const kept: string[] = [];
  const removed: string[] = [];
  for (const p of parts) (findDisallowedClaims(p).length ? removed : kept).push(p);
  return { text: kept.join(" ").trim(), removed };
}

export const SUPPLEMENT_DISCLAIMER =
  "These statements have not been evaluated by the Food and Drug Administration. This product is not intended to diagnose, treat, cure, or prevent any disease.";

export function disclaimerIsAdequate(text: string | null | undefined): boolean {
  const t = (text ?? "").toLowerCase();
  return t.includes("not been evaluated by the food and drug administration") && t.includes("not intended to diagnose, treat, cure, or prevent any disease");
}
