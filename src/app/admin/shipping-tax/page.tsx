import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { getCheckoutSettings, tiersToText, SUGGESTED_TIER_HINT } from "@/lib/checkout/settings";
import { US_STATES } from "@/lib/checkout/states";
import { getPricingPolicy } from "@/lib/commerce/policy";
import { money } from "@/lib/format";
import { deleteTaxRateAction, saveCheckoutSettingsAction, saveTaxRateAction } from "../returns/actions";

export default async function ShippingTaxPage({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  await requireAdmin();
  const sp = await searchParams;
  const [s, rates, policy, missingWeight] = await Promise.all([
    getCheckoutSettings(db),
    db.taxRate.findMany({ orderBy: { jurisdiction: "asc" } }),
    getPricingPolicy(db),
    db.variant.count({ where: { available: true, weightGrams: null } }),
  ]);
  const input = "mt-1 w-full rounded border px-2 py-1";
  return (
    <div className="max-w-2xl space-y-8">
      <h1 className="text-2xl font-bold">Shipping and tax</h1>
      {sp.msg ? <p className="rounded bg-neutral-100 p-3 text-sm">{sp.msg}</p> : null}
      <form action={saveCheckoutSettingsAction} className="space-y-4 rounded-xl border p-5 text-sm">
        <h2 className="font-bold">Shipping charged to customers</h2>
        <p className="text-xs text-neutral-500">Orders at or above {money(policy.freeShippingThresholdCents)} ship free (change it under Automation &amp; settings). Below that, the method below uses package weight and what the supplier charges us. Where an item has no weight or no supplier freight, the flat rate is charged instead. {missingWeight} available variants have no weight yet.</p>
        <label className="block">Method
          <select name="shippingStrategy" defaultValue={s.shippingStrategy} className={input}>
            <option value="HIGHER_OF">Higher of weight tier and supplier freight</option>
            <option value="SUPPLIER_FREIGHT">Supplier freight (plus markup)</option>
            <option value="WEIGHT_TIERS">Weight tiers</option>
            <option value="FLAT">Flat rate only</option>
          </select>
        </label>
        <div className="grid grid-cols-3 gap-3">
          <label>Flat / fallback ($)<input name="flatShipping" type="number" step="0.01" min="0" defaultValue={(s.flatShippingCents / 100).toFixed(2)} className={input} /></label>
          <label>Handling added ($)<input name="handling" type="number" step="0.01" min="0" defaultValue={(s.handlingCents / 100).toFixed(2)} className={input} /></label>
          <label>Freight markup (%)<input name="freightMarkupPct" type="number" step="0.1" min="0" max="100" defaultValue={s.freightMarkupBps / 100} className={input} /></label>
        </div>
        <label className="block">Weight tiers, per package (grams=dollars, comma separated)
          <input name="weightTiers" defaultValue={tiersToText(s.weightTiers)} placeholder={SUGGESTED_TIER_HINT} className={input} />
        </label>
        <p className="text-xs text-neutral-500">Example: {SUGGESTED_TIER_HINT} means up to 500 g costs $3.99, up to 2 kg $5.99 and so on. Those numbers are an illustration, not quotes. A package heavier than the top tier has no rate and falls back to the flat rate.</p>
        <h2 className="pt-2 font-bold">Sales tax</h2>
        <label className="block">Mode
          <select name="taxMode" defaultValue={s.taxMode} className={input}>
            <option value="OFF">Off (no tax collected)</option>
            <option value="TABLE">My own rate table (below)</option>
            <option value="STRIPE_TAX">Stripe Tax (needs Stripe Tax enabled and registrations set up in Stripe)</option>
          </select>
        </label>
        <label className="flex items-center gap-2"><input type="checkbox" name="taxShipping" defaultChecked={s.taxShipping} /> Tax shipping too (rate table mode)</label>
        <label className="block">Default Stripe tax code (optional, txcd_…)
          <input name="defaultTaxCode" defaultValue={s.defaultTaxCode ?? ""} placeholder="txcd_99999999" className={input} />
        </label>
        <p className="text-xs text-neutral-500">Products with their own tax code (set by the compliance tools) use that. Other products use this default, then Stripe&apos;s general default.</p>
        <button className="btn-primary">Save shipping and tax</button>
      </form>

      <section className="space-y-3 rounded-xl border p-5 text-sm">
        <h2 className="font-bold">Rate table</h2>
        <p className="text-xs text-neutral-500">Only states listed and marked registered collect tax. Shoppers choose their state in the cart. Rates are yours to confirm with a tax professional; none are pre-filled.</p>
        <ul className="divide-y">
          {rates.map((r) => (
            <li key={r.id} className="flex items-center justify-between py-1">
              <span>{r.jurisdiction.replace("US-", "")} · {(r.rateBps / 100).toFixed(2)}% · {r.registered ? "registered" : "not registered"}{r.label ? ` · ${r.label}` : ""}</span>
              <form action={deleteTaxRateAction}><input type="hidden" name="id" value={r.id} /><button className="underline">Remove</button></form>
            </li>
          ))}
          {rates.length === 0 ? <li className="py-1 text-neutral-500">No rates yet.</li> : null}
        </ul>
        <form action={saveTaxRateAction} className="flex flex-wrap items-end gap-2">
          <label>State<select name="state" required defaultValue="" className="mt-1 block rounded border px-2 py-1"><option value="" disabled>Choose…</option>{US_STATES.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select></label>
          <label>Rate (%)<input name="ratePct" type="number" step="0.01" min="0" max="20" required className="mt-1 block w-24 rounded border px-2 py-1" /></label>
          <label>Note<input name="label" maxLength={60} className="mt-1 block w-40 rounded border px-2 py-1" /></label>
          <label className="flex items-center gap-1"><input type="checkbox" name="registered" defaultChecked /> registered</label>
          <button className="rounded border px-3 py-1">Save rate</button>
        </form>
      </section>
    </div>
  );
}
