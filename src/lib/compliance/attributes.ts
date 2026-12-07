import type { Prisma } from "@prisma/client";
import type { SupplierCompliance } from "../supplier/types";
import { SUPPLEMENT_DISCLAIMER } from "./claims";

export function normaliseBrandKey(brand: string | null | undefined): string | null {
  const k = (brand ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  return k || null;
}

/** GTIN digits only; 8, 12, 13 or 14 digits, else null. */
export function normaliseUpc(raw: string | null | undefined): string | null {
  const d = (raw ?? "").replace(/\D+/g, "");
  return [8, 12, 13, 14].includes(d.length) ? d : null;
}

/** Product columns from what a supplier provided. Unknown stays unknown: nothing is defaulted to "declared". */
export function attributesFromSupplier(c: SupplierCompliance | undefined, origin?: string): Prisma.ProductUncheckedCreateInput extends infer T ? Partial<T> : never {
  const a: Record<string, unknown> = {};
  if (!c && !origin) return a as never;
  if (origin) a.countryOfOrigin = origin;
  if (!c) return a as never;
  if (c.ingredients) a.ingredients = c.ingredients;
  if (c.allergens !== undefined) { a.allergens = c.allergens; a.allergensDeclared = true; }
  if (c.netQuantity) a.netQuantity = c.netQuantity;
  if (c.manufacturer) a.manufacturer = c.manufacturer;
  if (c.importerName) a.importerName = c.importerName;
  if (c.caffeineMg !== undefined && c.caffeineMg !== null) { a.caffeineMg = c.caffeineMg; a.caffeineDeclared = true; }
  if (c.ageRestriction !== undefined) { a.ageRestriction = c.ageRestriction; a.ageReviewed = true; }
  if (c.supplementFacts) a.supplementFacts = c.supplementFacts as Prisma.InputJsonValue;
  if (c.factsPanelUrl) a.factsPanelUrl = c.factsPanelUrl;
  if (c.prop65Warning) a.prop65Warning = c.prop65Warning;
  if (c.safetyWarnings) a.safetyWarnings = c.safetyWarnings;
  if (c.directions) a.directions = c.directions;
  const upc = normaliseUpc(c.upc);
  if (upc) a.upc = upc;
  return a as never;
}

export function defaultDisclaimerFor(kind: string | null): string | undefined {
  return kind === "SUPPLEMENT" ? SUPPLEMENT_DISCLAIMER : undefined;
}
