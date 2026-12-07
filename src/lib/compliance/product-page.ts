// What a product page must show, derived from stored product data. Pure, so it is unit-tested; the React panel only renders it.
import type { IngestibleKind } from "../catalog/taxonomy";
import { SUPPLEMENT_DISCLAIMER, stripClaims } from "./claims";

export interface PageProduct {
  description: string;
  ingestibleKind: string | null;
  ingredients: string | null;
  allergens: string[];
  allergensDeclared: boolean;
  netQuantity: string | null;
  manufacturer: string | null;
  importerName: string | null;
  countryOfOrigin: string | null;
  caffeineMg: number | null;
  caffeineDeclared: boolean;
  ageRestriction: number | null;
  supplementFacts: unknown;
  factsPanelUrl: string | null;
  disclaimerText: string | null;
  prop65Warning: string | null;
  safetyWarnings: string | null;
  directions: string | null;
}

export interface SafetyView {
  description: string;
  kind: IngestibleKind | null;
  rows: { label: string; value: string }[];
  ageNotice: string | null;
  caffeineStatement: string | null;
  allergenStatement: string | null;
  facts: { title: string; servingSize?: string; servingsPerContainer?: string; rows: { name: string; amount: string; dailyValue?: string }[] } | null;
  factsPanelUrl: string | null;
  disclaimer: string | null;
  prop65: string | null;
  warnings: string | null;
  directions: string | null;
  showSection: boolean;
}

export const FACTS_TITLE: Record<IngestibleKind, string> = { SUPPLEMENT: "Supplement Facts", FOOD: "Nutrition Facts", ENERGY_DRINK: "Nutrition / Supplement Facts", PET_FOOD: "Guaranteed Analysis" };

export function buildSafetyView(p: PageProduct): SafetyView {
  const kind = (p.ingestibleKind as IngestibleKind | null) ?? null;
  const rows: { label: string; value: string }[] = [];
  if (p.netQuantity) rows.push({ label: "Net quantity", value: p.netQuantity });
  if (p.manufacturer) rows.push({ label: "Manufacturer", value: p.manufacturer });
  if (p.importerName) rows.push({ label: "Importer / distributor", value: p.importerName });
  if (p.countryOfOrigin) rows.push({ label: "Country of origin", value: p.countryOfOrigin });
  if (p.ingredients) rows.push({ label: "Ingredients", value: p.ingredients });
  const sf = p.supplementFacts as { servingSize?: string; servingsPerContainer?: string; rows?: { name: string; amount: string; dailyValue?: string }[] } | null;
  const facts = sf?.rows?.length ? { title: FACTS_TITLE[kind ?? "FOOD"], servingSize: sf.servingSize, servingsPerContainer: sf.servingsPerContainer, rows: sf.rows } : null;
  const allergenStatement = p.allergens.length
    ? `Contains: ${p.allergens.join(", ")}`
    : p.allergensDeclared && kind && kind !== "PET_FOOD" ? "No allergens declared by the supplier. Check the product label before use." : null;
  const caffeineStatement = p.caffeineDeclared && p.caffeineMg !== null ? (p.caffeineMg === 0 ? "Caffeine: 0 mg per serving" : `Caffeine: ${p.caffeineMg} mg per serving`) : null;
  const disclaimer = kind === "SUPPLEMENT" ? (p.disclaimerText ?? SUPPLEMENT_DISCLAIMER) : null;
  const ageNotice = p.ageRestriction ? `Adults only: intended for purchasers aged ${p.ageRestriction} or older.` : null;
  const view: SafetyView = {
    description: stripClaims(p.description).text, kind, rows, ageNotice, caffeineStatement, allergenStatement, facts,
    factsPanelUrl: p.factsPanelUrl, disclaimer, prop65: p.prop65Warning, warnings: p.safetyWarnings, directions: p.directions, showSection: false,
  };
  view.showSection = !!(rows.length || ageNotice || caffeineStatement || allergenStatement || facts || p.factsPanelUrl || disclaimer || p.prop65Warning || p.safetyWarnings || p.directions);
  return view;
}
