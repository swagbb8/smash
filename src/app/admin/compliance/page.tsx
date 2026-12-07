import Link from "next/link";
import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { complianceCounts } from "@/lib/compliance/admin";
import { isOverridable } from "@/lib/compliance/never-sell";
import { hasFactsPanel } from "@/lib/compliance/gate";
import { markNoticesReadAction, noteCaseAction, overrideRuleAction, saveFactsAction } from "./actions";

const PAGE_SIZE = 25;
const STATUSES = [["ALL", "All open"], ["HELD", "Held (data)"], ["BLOCKED", "Blocked (never-sell)"], ["QUARANTINED", "Quarantined (recall)"]] as const;
type Reason = { source: string; code: string; message: string; severity?: string };

export default async function CompliancePage({ searchParams }: { searchParams: Promise<{ msg?: string; status?: string; page?: string }> }) {
  await requireAdmin();
  const sp = await searchParams;
  const status = STATUSES.some(([k]) => k === sp.status) ? sp.status! : "ALL";
  const page = Math.max(1, Number(sp.page ?? 1) || 1);
  const where = status === "ALL" ? { complianceStatus: { not: "CLEARED" } } : { complianceStatus: status };
  const [counts, notices, items, total, categories] = await Promise.all([
    complianceCounts(db),
    db.complianceNotice.findMany({ where: { readAt: null }, orderBy: { createdAt: "desc" }, take: 10 }),
    db.product.findMany({ where, orderBy: { updatedAt: "desc" }, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE, include: { category: true, complianceCases: { where: { status: "OPEN" } } } }),
    db.product.count({ where }),
    db.category.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true, parentId: true } }),
  ]);
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-bold">Compliance</h1>
      <p className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
        Engineering controls only. These checks are not legal advice and do not make the store compliant by themselves. See docs/compliance/OWNER_LEGAL_REVIEW.md for what needs your or a lawyer&apos;s decision.
      </p>
      {sp.msg ? <p className="rounded bg-neutral-100 p-3 text-sm">{sp.msg}</p> : null}
      <nav className="flex flex-wrap gap-3 text-sm">
        <Link className="underline" href="/admin/compliance/categories">Category mapping ({counts.unmapped} unmapped)</Link>
        <Link className="underline" href="/admin/compliance/recalls">Recalls ({counts.quarantined} quarantined)</Link>
        <Link className="underline" href="/admin/compliance/overrides">Never-sell rules and overrides</Link>
      </nav>
      <div className="grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
        <Stat label="Held for data" value={counts.held} /><Stat label="Blocked (never-sell)" value={counts.blocked} />
        <Stat label="Quarantined (recall)" value={counts.quarantined} /><Stat label="Unmapped supplier categories" value={counts.unmapped} />
      </div>

      {notices.length > 0 ? (
        <section className="rounded border border-red-300 bg-red-50 p-3 text-sm">
          <div className="flex items-center justify-between"><h2 className="font-bold">Notices ({counts.notices} unread)</h2>
            <form action={markNoticesReadAction}><button className="underline">Mark all read</button></form></div>
          <ul className="mt-2 space-y-1">{notices.map((n) => (
            <li key={n.id}><span className="font-semibold">{n.title}</span> <span className="text-neutral-600">{n.createdAt.toLocaleString("en-US")}</span>{n.body ? <p className="text-neutral-700">{n.body}</p> : null}{n.link ? <Link className="underline" href={n.link}>Open</Link> : null}</li>
          ))}</ul>
        </section>
      ) : null}

      <h2 className="text-lg font-bold">Review queue <span className="text-sm font-normal text-neutral-500">({total} products, none of them sellable)</span></h2>
      <nav className="flex gap-3 text-sm">{STATUSES.map(([k, l]) => <Link key={k} href={`/admin/compliance?status=${k}`} className={`rounded border px-3 py-1 ${status === k ? "font-semibold" : ""}`}>{l}</Link>)}</nav>
      {items.length === 0 ? <p className="text-sm text-neutral-500">Nothing in the queue.</p> : null}
      <ul className="space-y-3">
        {items.map((p) => {
          const reasons = (p.complianceReasons ?? []) as Reason[];
          const sf = p.supplementFacts as { servingSize?: string; rows?: { name: string; amount: string; dailyValue?: string }[] } | null;
          return (
            <li key={p.id} className="rounded border p-3 text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p><span className={`mr-2 rounded px-2 py-0.5 text-xs font-semibold ${p.complianceStatus === "HELD" ? "bg-amber-100" : "bg-red-100"}`}>{p.complianceStatus}</span><span className="font-semibold">{p.title}</span> <span className="text-neutral-500">{p.category?.name ?? "no department"}{p.ingestibleKind ? ` · ${p.ingestibleKind.toLowerCase().replace("_", " ")}` : ""}</span></p>
                <Link className="underline" href={`/product/${p.slug}`}>storefront page</Link>
              </div>
              <ul className="mt-1 list-disc pl-5 text-neutral-800">{reasons.map((r, i) => <li key={i}>{r.message}{r.severity === "REVIEW" ? " (can be overridden with a reason)" : ""}</li>)}</ul>

              {reasons.filter((r) => r.source === "NEVER_SELL" && isOverridable(r.code)).map((r) => (
                <form key={r.code} action={overrideRuleAction} className="mt-2 flex flex-wrap items-end gap-2">
                  <input type="hidden" name="productId" value={p.id} /><input type="hidden" name="ruleId" value={r.code} />
                  <label className="text-xs">Override &quot;{r.code}&quot; (reason is audited)<input name="reason" required minLength={10} placeholder="e.g. authorised reseller agreement on file" className="mt-1 block w-72 rounded border px-2 py-1 text-sm" /></label>
                  <button className="rounded border px-3 py-1">Record override</button>
                </form>
              ))}
              {reasons.some((r) => r.code === "ingestible-inference") ? (
                <form action={overrideRuleAction} className="mt-2 flex flex-wrap items-end gap-2">
                  <input type="hidden" name="productId" value={p.id} /><input type="hidden" name="ruleId" value="ingestible-inference" />
                  <label className="text-xs">This is general merchandise, not ingestible (reason is audited)<input name="reason" required minLength={10} className="mt-1 block w-72 rounded border px-2 py-1 text-sm" /></label>
                  <button className="rounded border px-3 py-1">Record override</button>
                </form>
              ) : null}

              <details className="mt-2">
                <summary className="cursor-pointer font-semibold underline">Edit product facts and re-check</summary>
                <form action={saveFactsAction} className="mt-2 grid gap-2 md:grid-cols-2">
                  <input type="hidden" name="productId" value={p.id} />
                  <Field label="Department"><select name="categoryId" defaultValue={p.categoryId ?? ""} className="w-full rounded border px-2 py-1"><option value="">(none)</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.parentId ? "  - " : ""}{c.name}</option>)}</select></Field>
                  <Field label="Kind override (blank = from department)"><select name="ingestibleKind" defaultValue="" className="w-full rounded border px-2 py-1">{["", "FOOD", "SUPPLEMENT", "ENERGY_DRINK", "PET_FOOD"].map((k) => <option key={k} value={k}>{k || "from department"}</option>)}</select></Field>
                  <Field label="Ingredients" wide><textarea name="ingredients" defaultValue={p.ingredients ?? ""} rows={2} className="w-full rounded border px-2 py-1" /></Field>
                  <Field label="Allergens (comma separated)"><input name="allergens" defaultValue={p.allergens.join(", ")} className="w-full rounded border px-2 py-1" /></Field>
                  <label className="flex items-center gap-2"><input type="checkbox" name="allergensDeclared" defaultChecked={p.allergensDeclared} /> Allergen statement verified (tick even if none)</label>
                  <Field label="Net quantity"><input name="netQuantity" defaultValue={p.netQuantity ?? ""} className="w-full rounded border px-2 py-1" /></Field>
                  <Field label="Manufacturer"><input name="manufacturer" defaultValue={p.manufacturer ?? ""} className="w-full rounded border px-2 py-1" /></Field>
                  <Field label="Importer / distributor"><input name="importerName" defaultValue={p.importerName ?? ""} className="w-full rounded border px-2 py-1" /></Field>
                  <Field label="Country of origin"><input name="countryOfOrigin" defaultValue={p.countryOfOrigin ?? ""} className="w-full rounded border px-2 py-1" /></Field>
                  <Field label="Caffeine mg per serving"><input name="caffeineMg" type="number" min={0} defaultValue={p.caffeineMg ?? ""} className="w-full rounded border px-2 py-1" /></Field>
                  <label className="flex items-center gap-2"><input type="checkbox" name="caffeineDeclared" defaultChecked={p.caffeineDeclared} /> Caffeine statement verified (0 is valid)</label>
                  <Field label="Minimum age (blank = none)"><input name="ageRestriction" type="number" min={0} max={99} defaultValue={p.ageRestriction ?? ""} className="w-full rounded border px-2 py-1" /></Field>
                  <label className="flex items-center gap-2"><input type="checkbox" name="ageReviewed" defaultChecked={p.ageReviewed} /> Age flag reviewed</label>
                  <Field label="Facts rows, one per line: name | amount | % daily value" wide><textarea name="facts" rows={4} defaultValue={(sf?.rows ?? []).map((r) => [r.name, r.amount, r.dailyValue ?? ""].join(" | ")).join("\n")} className="w-full rounded border px-2 py-1 font-mono text-xs" /></Field>
                  <Field label="Serving size"><input name="servingSize" defaultValue={sf?.servingSize ?? ""} className="w-full rounded border px-2 py-1" /></Field>
                  <Field label={`Facts panel image URL ${hasFactsPanel(p) ? "(have one)" : ""}`}><input name="factsPanelUrl" defaultValue={p.factsPanelUrl ?? ""} className="w-full rounded border px-2 py-1" /></Field>
                  <Field label="Supplement disclaimer" wide><textarea name="disclaimerText" rows={2} defaultValue={p.disclaimerText ?? ""} className="w-full rounded border px-2 py-1" /></Field>
                  <Field label="Prop 65 warning text (only if you determined one applies)" wide><textarea name="prop65Warning" rows={2} defaultValue={p.prop65Warning ?? ""} className="w-full rounded border px-2 py-1" /></Field>
                  <Field label="Safety warnings"><input name="safetyWarnings" defaultValue={p.safetyWarnings ?? ""} className="w-full rounded border px-2 py-1" /></Field>
                  <Field label="Directions"><input name="directions" defaultValue={p.directions ?? ""} className="w-full rounded border px-2 py-1" /></Field>
                  <Field label="UPC / GTIN (digits)"><input name="upc" defaultValue={p.upc ?? ""} className="w-full rounded border px-2 py-1" /></Field>
                  <Field label="Stripe tax code (txcd_########)"><input name="taxCode" defaultValue={p.taxCode ?? ""} className="w-full rounded border px-2 py-1" /></Field>
                  <Field label="Description (remove disease claims here)" wide><textarea name="description" rows={3} defaultValue={p.description} className="w-full rounded border px-2 py-1" /></Field>
                  <div className="md:col-span-2"><button className="btn-primary px-4 py-2">Save and re-check</button></div>
                </form>
              </details>
              {p.complianceCases.map((c) => (
                <form key={c.id} action={noteCaseAction} className="mt-2 flex items-end gap-2 text-xs">
                  <input type="hidden" name="caseId" value={c.id} /><span className="w-24 text-neutral-500">{c.kind}</span>
                  <input name="note" defaultValue={c.note ?? ""} placeholder="owner note" className="w-64 rounded border px-2 py-1" /><button className="underline">Save note</button>
                </form>
              ))}
            </li>
          );
        })}
      </ul>
      <div className="flex gap-4 text-sm">
        {page > 1 ? <Link href={`?status=${status}&page=${page - 1}`}>← Prev</Link> : null}
        {page * PAGE_SIZE < total ? <Link href={`?status=${status}&page=${page + 1}`}>Next →</Link> : null}
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return <div className="rounded border p-3"><p className="text-xs text-neutral-500">{label}</p><p className="text-xl font-extrabold">{value}</p></div>;
}
function Field({ label, children, wide }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return <label className={`block text-xs ${wide ? "md:col-span-2" : ""}`}>{label}<span className="mt-1 block">{children}</span></label>;
}
