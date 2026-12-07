import { complianceCounts } from "@/lib/compliance/admin";
import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { financeSummary, bestSellers, supplierReliability } from "@/lib/automation/reports";
import { getControls } from "@/lib/runtime";
import { money } from "@/lib/format";


function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border p-4">
      <p className="text-xs uppercase tracking-wide text-neutral-500">{label}</p>
      <p className="mt-1 text-xl font-bold">{value}</p>
    </div>
  );
}

export default async function AdminOverview() {
  await requireAdmin();
  const [fin, best, rel, controls, productCounts, pendingSupplier, compliance] = await Promise.all([
    financeSummary(db),
    bestSellers(db, 5),
    supplierReliability(db),
    getControls(),
    db.product.groupBy({ by: ["published"], _count: { _all: true } }),
    db.order.count({ where: { status: "PAID" } }),
    complianceCounts(db),
  ]);
  const published = productCounts.find((p) => p.published)?._count._all ?? 0;
  const unpublished = productCounts.find((p) => !p.published)?._count._all ?? 0;
  return (
    <div className="space-y-8">
      <h1 className="text-2xl font-bold">Overview</h1>
      {controls.emergencyShutdown ? <p className="rounded bg-red-600 p-3 font-semibold text-white">EMERGENCY SHUTDOWN IS ACTIVE — checkout and supplier orders are blocked.</p> : null}
      {compliance.quarantined > 0 || compliance.notices > 0 ? (
        <p className="rounded bg-red-50 p-3 text-sm text-red-900"><a className="font-semibold underline" href="/admin/compliance">Compliance</a>: {compliance.quarantined} recall quarantine(s), {compliance.notices} unread notice(s), {compliance.held} held, {compliance.blocked} blocked, {compliance.unmapped} unmapped supplier categories.</p>
      ) : null}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Gross revenue" value={money(fin.grossRevenueCents)} />
        <Stat label="Refunds" value={money(fin.refundsCents)} />
        <Stat label="Supplier expenses" value={money(fin.supplierCostCents)} />
        <Stat label="Payment fees (est.)" value={money(fin.paymentFeesCents)} />
        <Stat label="Net operating profit" value={money(fin.netOperatingProfitCents)} />
        <Stat label="Outstanding orders" value={String(fin.outstandingOrders)} />
        <Stat label="Published / unpublished" value={`${published} / ${unpublished}`} />
        <Stat label="Paid, awaiting supplier" value={String(pendingSupplier)} />
      </div>
      <p className="text-sm text-neutral-600">Unprofitable orders flagged: {fin.unprofitableOrderIds.length}. Live checkout: {controls.liveCheckoutEnabled ? "authorised" : "off (test mode only)"}. Supplier orders: {controls.supplierOrdersEnabled ? "authorised" : "off"}.</p>
      <section>
        <h2 className="mb-2 font-bold">Best sellers</h2>
        <ol className="list-decimal pl-5 text-sm">{best.map((b) => <li key={b.productId}>{b.title} — {b.units} units</li>)}</ol>
        {best.length === 0 ? <p className="text-sm text-neutral-500">No sales yet.</p> : null}
      </section>
      <section>
        <h2 className="mb-2 font-bold">Supplier reliability</h2>
        <table className="w-full text-sm">
          <thead className="text-left text-neutral-500"><tr><th>Supplier</th><th>Orders</th><th>Score</th><th>Failures</th></tr></thead>
          <tbody>
            {rel.map((s) => (
              <tr key={s.id} className="border-t"><td className="py-1">{s.name}</td><td>{s._count.orders}</td><td>{(s.reliability?.score ?? 0.5).toFixed(2)}</td><td>{s.reliability?.failureCount ?? 0}</td></tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
