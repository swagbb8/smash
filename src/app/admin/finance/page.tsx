import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { financeSummary, supplierReliability } from "@/lib/automation/reports";
import { money } from "@/lib/format";


export default async function AdminFinance({ searchParams }: { searchParams: Promise<{ range?: string }> }) {
  await requireAdmin();
  const sp = await searchParams;
  const days = sp.range === "all" ? null : Number(sp.range ?? 30);
  const since = days ? new Date(Date.now() - days * 86400e3) : undefined;
  const [f, rel, unprofitable] = await Promise.all([
    financeSummary(db, since),
    supplierReliability(db),
    db.order.findMany({ where: { id: { in: (await financeSummary(db, since)).unprofitableOrderIds } }, select: { number: true, totalCents: true } }),
  ]);
  const rows: [string, number][] = [
    ["Gross revenue", f.grossRevenueCents], ["Refunds", -f.refundsCents], ["Net revenue", f.netRevenueCents],
    ["Supplier expenses", -f.supplierCostCents], ["Payment processing fees (estimated)", -f.paymentFeesCents],
    ["Net operating profit", f.netOperatingProfitCents],
  ];
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Finance</h1>
      <nav className="flex gap-3 text-sm">
        {[["7", "7 days"], ["30", "30 days"], ["all", "All time"]].map(([v, l]) => <a key={v} href={`?range=${v}`} className="underline">{l}</a>)}
      </nav>
      <table className="w-full max-w-xl text-sm">
        <tbody>
          {rows.map(([label, v]) => (
            <tr key={label} className="border-t"><td className="py-2">{label}</td><td className="text-right font-semibold">{money(v)}</td></tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-neutral-500">Payment fees are estimated at the standard card rate until Stripe balance transactions are synced. Supplier costs include freight.</p>
      <section>
        <h2 className="mb-2 font-bold">Unprofitable orders ({unprofitable.length})</h2>
        {unprofitable.length === 0 ? <p className="text-sm text-neutral-500">None flagged.</p> : (
          <ul className="text-sm">{unprofitable.map((o) => <li key={o.number}>{o.number} — {money(o.totalCents)}</li>)}</ul>
        )}
      </section>
      <section>
        <h2 className="mb-2 font-bold">Supplier reliability</h2>
        <ul className="text-sm">{rel.map((s) => <li key={s.id}>{s.name}: score {(s.reliability?.score ?? 0.5).toFixed(2)}, orders {s._count.orders}</li>)}</ul>
      </section>
    </div>
  );
}
