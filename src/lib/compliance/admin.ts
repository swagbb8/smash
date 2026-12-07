// Owner actions on the compliance review queue. Each one writes to the audit log and re-runs the evaluation, so
// "approving" a held product means completing its data: the gate, not the owner's click, decides sellability.
import type { Prisma, PrismaClient } from "@prisma/client";
import { normaliseUpc, normaliseBrandKey } from "./attributes";
import { refreshProductCompliance } from "./evaluate";

export interface FactsInput {
  categoryId?: string | null;
  ingestibleKind?: string | null;
  ingredients?: string | null;
  allergens?: string[];
  allergensDeclared?: boolean;
  netQuantity?: string | null;
  manufacturer?: string | null;
  importerName?: string | null;
  countryOfOrigin?: string | null;
  caffeineMg?: number | null;
  caffeineDeclared?: boolean;
  ageRestriction?: number | null;
  ageReviewed?: boolean;
  supplementFacts?: unknown;
  factsPanelUrl?: string | null;
  disclaimerText?: string | null;
  prop65Warning?: string | null;
  safetyWarnings?: string | null;
  directions?: string | null;
  description?: string;
  upc?: string | null;
  taxCode?: string | null;
}

import { TAX_CODE_PATTERN } from "../tax/tax-codes";
export { TAX_CODE_PATTERN };

export class FactsError extends Error {}

export async function saveProductFacts(db: PrismaClient, productId: string, input: FactsInput, actor = "owner") {
  if (input.taxCode && !TAX_CODE_PATTERN.test(input.taxCode)) throw new FactsError("tax code must look like txcd_99999999");
  if (input.upc && !normaliseUpc(input.upc)) throw new FactsError("UPC must be 8, 12, 13 or 14 digits");
  if (input.ageRestriction != null && (input.ageRestriction < 0 || input.ageRestriction > 99)) throw new FactsError("age restriction must be between 0 and 99");
  const data: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) if (v !== undefined) data[k] = v;
  if (input.upc !== undefined) data.upc = normaliseUpc(input.upc);
  if (input.supplementFacts !== undefined) data.supplementFacts = (input.supplementFacts ?? undefined) as Prisma.InputJsonValue | undefined;
  if (input.ingestibleKind === "") data.ingestibleKind = null;
  if (input.categoryId !== undefined) {
    // A department change resets the inherited kind so the new department decides it.
    if (input.ingestibleKind === undefined) data.ingestibleKind = null;
  }
  const before = await db.product.findUniqueOrThrow({ where: { id: productId }, select: { brand: true, complianceStatus: true } });
  void normaliseBrandKey; void before.brand;
  await db.product.update({ where: { id: productId }, data });
  await db.auditLog.create({ data: { actor, action: "compliance.facts", detail: { productId, fields: Object.keys(data) } } });
  return refreshProductCompliance(db, productId);
}

/** Records an owner note on a case. It never changes sellability. */
export async function noteCase(db: PrismaClient, caseId: string, note: string, actor = "owner") {
  if (note.trim().length < 5) throw new FactsError("a note is required");
  const c = await db.complianceCase.update({ where: { id: caseId }, data: { note: note.trim(), resolvedBy: actor } });
  await db.auditLog.create({ data: { actor, action: "compliance.note", detail: { caseId, productId: c.productId, note: note.trim() } } });
  return c;
}

export async function unreadNotices(db: PrismaClient) {
  return db.complianceNotice.findMany({ where: { readAt: null }, orderBy: { createdAt: "desc" }, take: 50 });
}

export async function complianceCounts(db: PrismaClient) {
  const [held, blocked, quarantined, unmapped, notices] = await Promise.all([
    db.product.count({ where: { complianceStatus: "HELD" } }),
    db.product.count({ where: { complianceStatus: "BLOCKED" } }),
    db.product.count({ where: { complianceStatus: "QUARANTINED" } }),
    db.categoryMapping.count({ where: { categoryId: null, ignored: false } }),
    db.complianceNotice.count({ where: { readAt: null } }),
  ]);
  return { held, blocked, quarantined, unmapped, notices };
}
