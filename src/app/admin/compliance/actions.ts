"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/admin/auth";
import { FactsError, noteCase, saveProductFacts, type FactsInput } from "@/lib/compliance/admin";
import { OverrideRefused, overrideNeverSellRule, revokeOverride } from "@/lib/compliance/never-sell";
import { resolveRecallMatch, runRecallCheck } from "@/lib/compliance/recalls/job";
import { setCategoryMapping } from "@/lib/catalog/category-mapping";

const back = (path: string, msg: string): never => redirect(`${path}?msg=${encodeURIComponent(msg)}`);
const text = (f: FormData, k: string) => { const v = String(f.get(k) ?? "").trim(); return v === "" ? null : v; };
const int = (f: FormData, k: string) => { const v = text(f, k); return v === null ? null : Number.parseInt(v, 10); };

export async function saveFactsAction(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("productId") ?? "");
  const rows: { name: string; amount: string; dailyValue?: string }[] = [];
  for (const line of (text(formData, "facts") ?? "").split("\n")) {
    const [name, amount, dv] = line.split("|").map((x) => x.trim());
    if (name && amount) rows.push({ name, amount, ...(dv ? { dailyValue: dv } : {}) });
  }
  const allergensRaw = text(formData, "allergens");
  const input: FactsInput = {
    categoryId: text(formData, "categoryId") ?? undefined,
    ingestibleKind: text(formData, "ingestibleKind") ?? "",
    ingredients: text(formData, "ingredients"),
    allergens: allergensRaw ? allergensRaw.split(",").map((s) => s.trim()).filter(Boolean) : [],
    allergensDeclared: formData.get("allergensDeclared") === "on",
    netQuantity: text(formData, "netQuantity"),
    manufacturer: text(formData, "manufacturer"),
    importerName: text(formData, "importerName"),
    countryOfOrigin: text(formData, "countryOfOrigin"),
    caffeineMg: int(formData, "caffeineMg"),
    caffeineDeclared: formData.get("caffeineDeclared") === "on",
    ageRestriction: int(formData, "ageRestriction"),
    ageReviewed: formData.get("ageReviewed") === "on",
    supplementFacts: rows.length ? { servingSize: text(formData, "servingSize") ?? undefined, rows } : null,
    factsPanelUrl: text(formData, "factsPanelUrl"),
    disclaimerText: text(formData, "disclaimerText"),
    prop65Warning: text(formData, "prop65Warning"),
    safetyWarnings: text(formData, "safetyWarnings"),
    directions: text(formData, "directions"),
    description: text(formData, "description") ?? undefined,
    upc: text(formData, "upc"),
    taxCode: text(formData, "taxCode"),
  };
  try {
    const out = await saveProductFacts(db, id, input);
    revalidatePath("/admin/compliance");
    back("/admin/compliance", out.status === "CLEARED" ? "Saved. All checks pass: the product is now sellable." : `Saved. Still ${out.status.toLowerCase()}: ${out.reasons.map((r) => r.message).join("; ")}`);
  } catch (e) {
    if (e instanceof FactsError) back("/admin/compliance", e.message);
    throw e;
  }
}

export async function overrideRuleAction(formData: FormData) {
  await requireAdmin();
  try {
    await overrideNeverSellRule(db, String(formData.get("productId")), String(formData.get("ruleId")), String(formData.get("reason") ?? ""));
    const { refreshProductCompliance } = await import("@/lib/compliance/evaluate");
    const out = await refreshProductCompliance(db, String(formData.get("productId")));
    revalidatePath("/admin/compliance");
    back("/admin/compliance", `Override recorded. Product is now ${out.status.toLowerCase()}.`);
  } catch (e) {
    if (e instanceof OverrideRefused) back("/admin/compliance", e.message);
    throw e;
  }
}

export async function revokeOverrideAction(formData: FormData) {
  await requireAdmin();
  const row = await revokeOverride(db, String(formData.get("overrideId")));
  const { refreshProductCompliance } = await import("@/lib/compliance/evaluate");
  await refreshProductCompliance(db, row.productId);
  revalidatePath("/admin/compliance/overrides");
  back("/admin/compliance/overrides", "Override revoked and the product re-checked.");
}

export async function noteCaseAction(formData: FormData) {
  await requireAdmin();
  try { await noteCase(db, String(formData.get("caseId")), String(formData.get("note") ?? "")); } catch (e) { if (e instanceof FactsError) back("/admin/compliance", e.message); throw e; }
  back("/admin/compliance", "Note saved.");
}

export async function mapCategoryAction(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("mappingId"));
  if (formData.get("ignore") === "1") {
    await setCategoryMapping(db, id, { ignore: true });
    back("/admin/compliance/categories", "Supplier category ignored: its products stay unsellable.");
  }
  const categoryId = String(formData.get("categoryId") ?? "");
  if (!categoryId) back("/admin/compliance/categories", "Choose a department first.");
  const out = await setCategoryMapping(db, id, { categoryId });
  revalidatePath("/admin/compliance/categories");
  back("/admin/compliance/categories", `Mapped. ${out.reevaluated} existing product(s) re-checked.`);
}

export async function runRecallsAction() {
  await requireAdmin();
  const r = await runRecallCheck(db);
  revalidatePath("/admin/compliance/recalls");
  back("/admin/compliance/recalls", `Recall check: ${Object.entries(r.fetched).map(([k, v]) => `${k} ${v}`).join(", ") || "no feeds read"}; ${r.newNotices} new notice(s), ${r.quarantined} quarantined, ${r.possible} possible${r.errors.length ? `; errors: ${r.errors.join(" | ")}` : ""}`);
}

export async function resolveMatchAction(formData: FormData) {
  await requireAdmin();
  const decision = formData.get("decision") === "CONFIRM" ? "CONFIRM" : "DISMISS";
  try {
    const out = await resolveRecallMatch(db, String(formData.get("matchId")), decision, String(formData.get("note") ?? ""));
    revalidatePath("/admin/compliance/recalls");
    back("/admin/compliance/recalls", decision === "DISMISS" ? (out.released ? "Dismissed. Product released and sellable again." : "Dismissed. Product stays held: other checks or matches are still open.") : "Confirmed. Product stays quarantined and its listings are unpublished.");
  } catch (e) {
    if (e instanceof Error && !("digest" in e)) back("/admin/compliance/recalls", e.message);
    throw e;
  }
}

export async function markNoticesReadAction() {
  await requireAdmin();
  await db.complianceNotice.updateMany({ where: { readAt: null }, data: { readAt: new Date() } });
  revalidatePath("/admin/compliance");
  back("/admin/compliance", "Notices marked read.");
}
