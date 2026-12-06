import { requireAdmin } from "@/lib/admin/auth";
import { getControls } from "@/lib/runtime";
import { stripeMode } from "@/lib/payments/stripe";
import { DEFAULT_POLICY } from "@/lib/automation/import";
import { updateControlsAction } from "../actions";
import { brand } from "@/config/brand";


export default async function Settings() {
  await requireAdmin();
  const c = await getControls();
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

      <section className="space-y-2 rounded-xl border p-5 text-sm">
        <h2 className="font-bold">Pricing policy (defaults)</h2>
        <p>Target margin {(DEFAULT_POLICY.targetMarginRate * 100).toFixed(0)}% · payment fee {(DEFAULT_POLICY.paymentFeeRate * 100).toFixed(1)}% + {DEFAULT_POLICY.paymentFeeFixedCents}¢ · overhead {(DEFAULT_POLICY.overheadRate * 100).toFixed(0)}% · minimum profit ${(DEFAULT_POLICY.minProfitCents / 100).toFixed(2)} · max delivery {DEFAULT_POLICY.maxDeliveryDays} days.</p>
        <p className="text-xs text-neutral-500">Editable in code (src/lib/automation/import.ts) until a policy table is added in the next iteration.</p>
      </section>

      <section className="space-y-2 rounded-xl border p-5 text-sm">
        <h2 className="font-bold">Configuration status</h2>
        <ul>{env.map(([k, ok]) => <li key={k}>{ok ? "✅" : "⚪"} {k}</li>)}</ul>
        <p className="text-xs text-neutral-500">Brand: {brand.name}. Set NEXT_PUBLIC_BRAND_* variables to rebrand.</p>
      </section>
    </div>
  );
}
