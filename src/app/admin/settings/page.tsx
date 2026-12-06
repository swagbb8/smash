import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { getControls } from "@/lib/runtime";
import { stripeMode } from "@/lib/payments/stripe";
import { getPricingPolicy } from "@/lib/commerce/policy";
import { updateControlsAction, updatePricingPolicyAction } from "../actions";
import { brand } from "@/config/brand";


export default async function Settings({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  await requireAdmin();
  const sp = await searchParams;
  const c = await getControls();
  const p = await getPricingPolicy(db);
  const mode = stripeMode();
  const env = [
    ["Database", !!process.env.DATABASE_URL],
    ["Stripe (" + mode + " mode)", mode !== "none"],
    ["Stripe webhook secret", !!process.env.STRIPE_WEBHOOK_SECRET && !process.env.STRIPE_WEBHOOK_SECRET.includes("REPLACE")],
    ["CJ API key", !!process.env.CJ_API_KEY],
    ["Cron secret", !!process.env.CRON_SECRET],
  ] as const;
  return (
    <div className="max-w-2xl space-y-8">
      <h1 className="text-2xl font-bold">Automation & settings</h1>

      <form action={updateControlsAction} className="space-y-4 rounded-xl border p-5 text-sm">
        <h2 className="font-bold">Safety controls</h2>
        <label className="flex items-center gap-2"><input type="checkbox" name="emergencyShutdown" defaultChecked={c.emergencyShutdown} /> Emergency shutdown (blocks checkout and supplier orders)</label>
        <label className="flex items-center gap-2"><input type="checkbox" name="liveCheckoutEnabled" defaultChecked={c.liveCheckoutEnabled} /> Authorise LIVE Stripe payments (only applies if a live key is configured)</label>
        <label className="flex items-center gap-2"><input type="checkbox" name="supplierOrdersEnabled" defaultChecked={c.supplierOrdersEnabled} /> Authorise real supplier order submission</label>
        <div className="grid grid-cols-2 gap-3">
          <label>Daily supplier spend cap ($)<input name="dailyCap" type="number" min="0" defaultValue={c.dailySupplierSpendCapCents / 100} className="mt-1 w-full rounded border px-2 py-1" /></label>
          <label>Per-order supplier cap ($)<input name="perOrderCap" type="number" min="0" defaultValue={c.perOrderSupplierCapCents / 100} className="mt-1 w-full rounded border px-2 py-1" /></label>
        </div>
        <p className="text-xs text-neutral-500">A cap of $0 blocks all supplier spending. Caps apply to the cost of each order to suppliers, including freight.</p>
        <button className="btn-primary">Save controls</button>
      </form>

      {sp.msg ? <p className="rounded bg-neutral-100 p-3 text-sm">{sp.msg}</p> : null}
      <form action={updatePricingPolicyAction} className="space-y-4 rounded-xl border p-5 text-sm">
        <h2 className="font-bold">Pricing policy</h2>
        <p className="text-xs text-neutral-500">Drives import and the hourly reprice job. Retail = cost + freight, plus the payment fee, sized so the margin target holds after every allowance. Price never falls below the minimum profit.</p>
        <div className="grid grid-cols-2 gap-3">
          <label>Target margin (%)<input name="targetMarginPct" type="number" step="0.1" min="0" defaultValue={+(p.targetMarginRate * 100).toFixed(2)} className="mt-1 w-full rounded border px-2 py-1" /></label>
          <label>Minimum profit per unit ($)<input name="minProfitDollars" type="number" step="0.01" min="0" defaultValue={(p.minProfitCents / 100).toFixed(2)} className="mt-1 w-full rounded border px-2 py-1" /></label>
          <label>Card fee (%)<input name="paymentFeePct" type="number" step="0.001" min="0" defaultValue={+(p.paymentFeeRate * 100).toFixed(3)} className="mt-1 w-full rounded border px-2 py-1" /></label>
          <label>Card fixed fee (¢)<input name="paymentFeeFixedCents" type="number" step="1" min="0" defaultValue={p.paymentFeeFixedCents} className="mt-1 w-full rounded border px-2 py-1" /></label>
          <label>Overhead (%)<input name="overheadPct" type="number" step="0.1" min="0" defaultValue={+(p.overheadRate * 100).toFixed(2)} className="mt-1 w-full rounded border px-2 py-1" /></label>
          <label>Advertising allowance (%)<input name="advertisingPct" type="number" step="0.1" min="0" defaultValue={+(p.advertisingRate * 100).toFixed(2)} className="mt-1 w-full rounded border px-2 py-1" /></label>
          <label>Refund allowance (%)<input name="refundAllowancePct" type="number" step="0.1" min="0" defaultValue={+(p.refundAllowanceRate * 100).toFixed(2)} className="mt-1 w-full rounded border px-2 py-1" /></label>
          <label>Max delivery days<input name="maxDeliveryDays" type="number" step="1" min="1" max="365" defaultValue={p.maxDeliveryDays} className="mt-1 w-full rounded border px-2 py-1" /></label>
          <label>Free shipping from ($)<input name="freeShippingDollars" type="number" step="0.01" min="0" defaultValue={(p.freeShippingThresholdCents / 100).toFixed(2)} className="mt-1 w-full rounded border px-2 py-1" /></label>
          <label>Log reprice changes above ($)<input name="priceChangeToleranceDollars" type="number" step="0.01" min="0" defaultValue={(p.priceChangeToleranceCents / 100).toFixed(2)} className="mt-1 w-full rounded border px-2 py-1" /></label>
        </div>
        <p className="text-xs text-neutral-500">Smaller reprice moves are applied but not written to the price-change log.</p>
        <button className="btn-primary">Save pricing policy</button>
      </form>

      <section className="space-y-2 rounded-xl border p-5 text-sm">
        <h2 className="font-bold">Configuration status</h2>
        <ul>{env.map(([k, ok]) => <li key={k}>{ok ? "✅" : "⚪"} {k}</li>)}</ul>
        <p className="text-xs text-neutral-500">Brand: {brand.name}. Set NEXT_PUBLIC_BRAND_* variables to rebrand.</p>
      </section>
    </div>
  );
}
