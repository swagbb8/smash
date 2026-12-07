// Product compliance evaluation. One function decides whether a product may be sold, from stored product data, so
// import, sync, admin edits, category mapping and recall jobs all reach the same answer.
import type { Prisma, PrismaClient } from "@prisma/client";
import { categoryKind } from "../catalog/category-mapping";
import type { IngestibleKind } from "../catalog/taxonomy";
import { checkIngestibleGate, inferIngestibleKind } from "./gate";
import { SUPPLEMENT_DISCLAIMER } from "./claims";
import { evaluateNeverSell, type NeverSellMatch } from "./never-sell";

export type ComplianceStatus = "CLEARED" | "HELD" | "BLOCKED" | "QUARANTINED";
export interface Reason { source: "CATEGORY" | "INGESTIBLE" | "NEVER_SELL" | "RECALL"; code: string; message: string; severity?: string }

export interface Signals { supplierRestricted?: boolean; supplierRecalled?: boolean }

export interface ComplianceOutcome { status: ComplianceStatus; reasons: Reason[]; previous: ComplianceStatus; kind: IngestibleKind | null }

const RANK: Record<ComplianceStatus, number> = { CLEARED: 0, HELD: 1, BLOCKED: 2, QUARANTINED: 3 };

/** JSON comparison that ignores key order (Postgres jsonb does not keep it). */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}

type CaseRow = { id: string; kind: string; status: string; reasons: unknown };

/** Writes a case only when something changed, so re-evaluating an unchanged product costs no writes. */
async function setCase(db: PrismaClient, productId: string, kind: string, reasons: Reason[], existing: CaseRow | undefined) {
  if (reasons.length === 0) {
    if (existing?.status === "OPEN") {
      await db.complianceCase.update({ where: { id: existing.id }, data: { status: "RESOLVED", resolvedAt: new Date(), resolvedBy: "system", note: "checks now pass" } });
    }
    return;
  }
  const same = existing?.status === "OPEN" && stable(existing.reasons) === stable(reasons);
  if (same) return;
  const json = reasons as unknown as Prisma.InputJsonValue;
  await db.complianceCase.upsert({
    where: { productId_kind: { productId, kind } },
    create: { productId, kind, reasons: json },
    update: { reasons: json, status: "OPEN", resolvedAt: null, resolvedBy: null, note: null },
  });
}

/**
 * Re-evaluates one product and records the result: review-queue cases, Product.complianceStatus and reasons.
 * A product that is not CLEARED is also unpublished. An open RECALL case always keeps the product QUARANTINED.
 */
export async function refreshProductCompliance(db: PrismaClient, productId: string, signals: Signals = {}): Promise<ComplianceOutcome> {
  const p = await db.product.findUniqueOrThrow({
    where: { id: productId },
    include: {
      category: true,
      listings: { select: { supplierCategory: true, rawPayload: true, status: true } },
      complianceOverrides: { where: { revokedAt: null }, select: { ruleId: true } },
      complianceCases: { select: { id: true, kind: true, status: true, reasons: true } },
    },
  });
  const previous = p.complianceStatus as ComplianceStatus;
  const caseOf = (kind: string) => p.complianceCases.find((c) => c.kind === kind);
  const recallOpen = caseOf("RECALL")?.status === "OPEN";
  const overridden = new Set(p.complianceOverrides.map((o) => o.ruleId));

  const stored = p.listings.map((l) => (l.rawPayload ?? {}) as { restricted?: boolean; recalled?: boolean });
  const supplierRestricted = signals.supplierRestricted ?? stored.some((s) => s.restricted);
  const supplierRecalled = signals.supplierRecalled ?? stored.some((s) => s.recalled);

  // 1. Category: unmapped or excluded supplier categories hold the product.
  const category: Reason[] = [];
  if (!p.categoryId) category.push({ source: "CATEGORY", code: "unmapped", message: "supplier category is not mapped to a department; map it in Compliance > Categories" });

  // 2. Ingestible gate.
  const kind = (p.ingestibleKind as IngestibleKind | null) ?? (await categoryKind(db, p.categoryId));
  const ingestible: Reason[] = [];
  if (kind === "SUPPLEMENT" && !p.disclaimerText) {
    // System-supplied standard wording; the owner can edit it, and the gate rejects an incomplete edit.
    p.disclaimerText = SUPPLEMENT_DISCLAIMER;
    await db.product.update({ where: { id: p.id }, data: { disclaimerText: SUPPLEMENT_DISCLAIMER } });
  }
  if (kind) {
    for (const f of checkIngestibleGate({ ...p, kind, supplementFacts: p.supplementFacts })) ingestible.push({ source: "INGESTIBLE", ...f });
  } else if (p.categoryId && !overridden.has("ingestible-inference")) {
    const inferred = inferIngestibleKind(p.title, p.description);
    if (inferred) ingestible.push({ source: "INGESTIBLE", code: "ingestible-inference", message: `text looks like a ${inferred.toLowerCase().replace("_", " ")} product but its department is not ingestible; move it to the right department, or record an override if it is general merchandise` });
  }
  if (kind && p.ingestibleKind !== kind) await db.product.update({ where: { id: p.id }, data: { ingestibleKind: kind } });

  // 3. Never-sell rules, minus active owner overrides on REVIEW rules.
  const matches: NeverSellMatch[] = evaluateNeverSell({
    title: p.title, description: p.description, brand: p.brand, ingredients: p.ingredients,
    supplierCategory: p.listings.map((l) => l.supplierCategory).filter(Boolean).join(" "), categorySlug: p.category?.slug,
    supplierRestricted, supplierRecalled,
  }).filter((m) => m.severity === "HARD" || !overridden.has(m.ruleId));
  const neverSell: Reason[] = matches.map((m) => ({ source: "NEVER_SELL", code: m.ruleId, severity: m.severity, message: `${m.label}: matched "${m.matched}"${m.severity === "HARD" ? " (hard block)" : ""}` }));

  const recall: Reason[] = recallOpen ? [{ source: "RECALL", code: "recall-match", message: p.quarantineReason ?? "matched a recall notice" }] : [];

  await setCase(db, p.id, "CATEGORY", category, caseOf("CATEGORY"));
  await setCase(db, p.id, "INGESTIBLE", ingestible, caseOf("INGESTIBLE"));
  await setCase(db, p.id, "NEVER_SELL", neverSell, caseOf("NEVER_SELL"));

  let status: ComplianceStatus = "CLEARED";
  const bump = (s: ComplianceStatus) => { if (RANK[s] > RANK[status]) status = s; };
  if (category.length || ingestible.length) bump("HELD");
  if (neverSell.length) bump("BLOCKED");
  if (recall.length) bump("QUARANTINED");
  const reasons = [...recall, ...neverSell, ...category, ...ingestible];

  const data: Prisma.ProductUpdateInput = {
    complianceStatus: status,
    complianceReasons: reasons as unknown as Prisma.InputJsonValue,
    complianceCheckedAt: new Date(),
  };
  if (status !== "CLEARED") data.published = false;
  else if (previous !== "CLEARED") data.published = p.listings.some((l) => l.status === "PUBLISHED");
  await db.product.update({ where: { id: p.id }, data });
  return { status, reasons, previous, kind };
}

/** Re-evaluates every product (optionally one status only), in pages. Returns counts by resulting status. */
export async function refreshAllCompliance(db: PrismaClient, opts: { where?: Prisma.ProductWhereInput; batch?: number } = {}) {
  const counts: Record<ComplianceStatus, number> = { CLEARED: 0, HELD: 0, BLOCKED: 0, QUARANTINED: 0 };
  let cursor: string | undefined;
  for (;;) {
    const rows = await db.product.findMany({ where: opts.where, select: { id: true }, orderBy: { id: "asc" }, take: opts.batch ?? 200, ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}) });
    if (rows.length === 0) break;
    for (const r of rows) counts[(await refreshProductCompliance(db, r.id)).status]++;
    cursor = rows[rows.length - 1].id;
  }
  return counts;
}
