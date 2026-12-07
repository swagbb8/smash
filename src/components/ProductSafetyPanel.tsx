import Link from "next/link";
import { buildSafetyView, type PageProduct } from "@/lib/compliance/product-page";

/** Product safety and labelling information. Renders only what the product record holds; the gate guarantees the required fields exist for ingestibles. */
export function ProductSafetyPanel({ product }: { product: PageProduct }) {
  const v = buildSafetyView(product);
  if (!v.showSection) return null;
  return (
    <section aria-labelledby="safety-heading" data-testid="product-safety" className="max-w-3xl space-y-4 rounded-xl border border-neutral-200 p-4">
      <h2 id="safety-heading" className="text-lg font-bold">Product information</h2>
      {v.ageNotice ? <p data-testid="age-notice" className="rounded-lg bg-amber-50 p-3 text-sm font-semibold text-amber-950">{v.ageNotice}</p> : null}
      {v.caffeineStatement ? <p data-testid="caffeine" className="text-sm font-semibold">{v.caffeineStatement}</p> : null}
      {v.allergenStatement ? <p data-testid="allergens" className="text-sm font-semibold">{v.allergenStatement}</p> : null}
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[10rem_1fr]">
        {v.rows.map((r) => (<div key={r.label} className="contents"><dt className="font-medium text-neutral-700">{r.label}</dt><dd className="text-neutral-900">{r.value}</dd></div>))}
      </dl>
      {v.facts ? (
        <div data-testid="facts-panel" className="max-w-sm border-2 border-neutral-900 p-3 text-sm">
          <p className="text-xl font-black">{v.facts.title}</p>
          {v.facts.servingSize ? <p>Serving size: {v.facts.servingSize}</p> : null}
          {v.facts.servingsPerContainer ? <p>Servings per container: {v.facts.servingsPerContainer}</p> : null}
          <table className="mt-2 w-full border-t-4 border-neutral-900">
            <thead><tr className="text-left text-xs"><th className="py-1">Amount</th><th className="py-1 text-right">% Daily Value</th></tr></thead>
            <tbody>{v.facts.rows.map((r) => (<tr key={r.name} className="border-t"><td className="py-1">{r.name} {r.amount}</td><td className="py-1 text-right">{r.dailyValue ?? "†"}</td></tr>))}</tbody>
          </table>
          {v.facts.rows.some((r) => !r.dailyValue) ? <p className="mt-1 text-xs">† Daily Value not established.</p> : null}
        </div>
      ) : null}
      {!v.facts && v.factsPanelUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img data-testid="facts-panel" src={v.factsPanelUrl} alt={`${v.kind ? "Facts panel" : "Label"} for this product`} className="max-w-sm border" />
      ) : null}
      {v.directions ? <p className="text-sm"><span className="font-medium text-neutral-700">Directions: </span>{v.directions}</p> : null}
      {v.warnings ? <p className="text-sm"><span className="font-medium text-neutral-700">Warnings: </span>{v.warnings}</p> : null}
      {v.prop65 ? <p data-testid="prop65" className="rounded-lg border border-neutral-300 p-3 text-sm"><span className="font-bold">WARNING: </span>{v.prop65}</p> : null}
      {v.disclaimer ? <p data-testid="supplement-disclaimer" className="text-xs text-neutral-700">* {v.disclaimer}</p> : null}
      <p className="text-xs text-neutral-600">Information comes from the supplier and the label. <Link href="/product-safety" className="underline">Product safety and recalls</Link></p>
    </section>
  );
}
