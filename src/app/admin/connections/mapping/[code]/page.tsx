import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { loadFeedText, readSavedMapping } from "@/lib/supplier/connections";
import { definitionFor } from "@/lib/supplier/definitions";
import { FEED_PRESETS, MAPPING_FIELDS, feedColumns, previewFeed } from "@/lib/supplier/feed/mapping";
import type { FeedMapping } from "@/lib/supplier/feed/adapter";
import { notFound } from "next/navigation";
import { saveMappingAction } from "./actions";

export default async function MappingPage({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<{ msg?: string; preset?: string; format?: string; listField?: string }> }) {
  await requireAdmin();
  const { code } = await params;
  const sp = await searchParams;
  const def = definitionFor(code);
  if (!def || def.adapter !== "generic-feed") notFound();
  const saved = await readSavedMapping(db, code);
  const preset = sp.preset ? FEED_PRESETS[sp.preset]?.mapping : undefined;
  const base: Partial<FeedMapping> = { ...(saved ?? {}), ...(preset ?? {}) };
  const format = (sp.format as FeedMapping["format"]) ?? base.format ?? "csv";
  const listField = sp.listField ?? base.listField ?? "";

  let columns: string[] = [];
  let loadError = "";
  let text = "";
  try {
    text = await loadFeedText(db, code);
    columns = feedColumns(text, format, listField || undefined);
  } catch (e) {
    loadError = (e as Error).message;
  }
  let preview = null;
  if (text && columns.length && base.idField && base.titleField && base.priceField) {
    try { preview = previewFeed(text, { ...base, format, listField: listField || undefined } as FeedMapping); } catch (e) { loadError = (e as Error).message; }
  }
  const cur = base as Record<string, unknown>;
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-bold">Field mapping: {def.name}</h1>
      <p className="text-sm text-neutral-600">Choose which column of the supplier&apos;s file holds each value. Nothing is imported until you save, test the connection and enable the supplier.</p>
      {sp.msg ? <p className="rounded bg-neutral-100 p-3 text-sm">{sp.msg}</p> : null}
      <form method="get" className="flex flex-wrap items-end gap-3 text-sm">
        <label>Format <select name="format" defaultValue={format} className="rounded border px-2 py-1"><option>csv</option><option>json</option><option>xml</option></select></label>
        <label>Item tag / list path (XML/JSON) <input name="listField" defaultValue={listField} className="rounded border px-2 py-1" /></label>
        <label>Preset <select name="preset" defaultValue={sp.preset ?? ""} className="rounded border px-2 py-1"><option value="">none</option>{Object.entries(FEED_PRESETS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></label>
        <button className="rounded border px-3 py-1">Reload columns</button>
      </form>
      {loadError ? <p className="rounded bg-amber-100 p-3 text-sm">Could not read the feed: {loadError}</p> : null}
      <form action={saveMappingAction} className="space-y-3 rounded-xl border p-4 text-sm">
        <input type="hidden" name="code" value={code} />
        <input type="hidden" name="format" value={format} />
        <input type="hidden" name="listField" value={listField} />
        <div className="grid gap-3 md:grid-cols-2">
          {MAPPING_FIELDS.map((f) => (
            <label key={f.key} className="block">{f.label}{f.required ? " *" : ""}
              <select name={f.key} defaultValue={String(cur[f.key] ?? "")} className="mt-1 w-full rounded border px-2 py-1">
                <option value="">{f.required ? "choose a column" : "not in this feed"}</option>
                {[...new Set([...(columns), ...(cur[f.key] ? [String(cur[f.key])] : [])])].map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              {f.help ? <span className="text-xs text-neutral-500">{f.help}</span> : null}
            </label>
          ))}
        </div>
        <div className="grid gap-3 md:grid-cols-3">
          <label>Variant option columns (comma list)<input name="optionFields" defaultValue={(base.optionFields ?? []).join(",")} className="mt-1 w-full rounded border px-2 py-1" /></label>
          <label>Price multiplier (currency/adjustment)<input name="priceMultiplier" defaultValue={base.priceMultiplier ?? ""} className="mt-1 w-full rounded border px-2 py-1" /></label>
          <label>Flat shipping estimate (USD)<input name="shippingUsd" defaultValue={base.shippingUsd ?? ""} className="mt-1 w-full rounded border px-2 py-1" /></label>
          <label>Stock when no stock column<input name="stockDefault" defaultValue={base.stockDefault ?? ""} className="mt-1 w-full rounded border px-2 py-1" /></label>
          <label className="flex items-center gap-2"><input type="checkbox" name="decimalComma" defaultChecked={!!base.decimalComma} /> Prices use a decimal comma (12,50)</label>
        </div>
        <button className="rounded bg-neutral-900 px-3 py-1 text-white">Save mapping</button>
      </form>
      {preview ? (
        <section className="space-y-2 rounded-xl border p-4 text-sm" data-testid="mapping-preview">
          <h2 className="font-bold">Preview</h2>
          <p>{preview.rowCount} rows read, {preview.validProducts} valid products, {preview.skippedRows} skipped.</p>
          {preview.problems.map((p) => <p key={p} className="text-amber-700">{p}</p>)}
          <table className="w-full text-xs"><thead><tr><th className="text-left">ID</th><th className="text-left">Title</th><th>Cost</th><th>Stock</th><th>Variants</th><th>Images</th></tr></thead>
            <tbody>{preview.sample.map((r) => <tr key={r.id}><td>{r.id}</td><td>{r.title}</td><td className="text-center">${(r.costCents / 100).toFixed(2)}</td><td className="text-center">{r.stock}</td><td className="text-center">{r.variants}</td><td className="text-center">{r.images}</td></tr>)}</tbody></table>
        </section>
      ) : null}
    </div>
  );
}
