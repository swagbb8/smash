import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { money } from "@/lib/format";
import { loadSupplierComparisons } from "@/lib/commerce/supplier-compare";


export default async function AdminComparison() {
  await requireAdmin();
  const products = await loadSupplierComparisons(db);
  const withEligible = products.filter((p) => p.cheapestEligibleCode !== null).length;
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Supplier comparison</h1>
      <p className="text-sm text-neutral-600">
        Products sold by more than one supplier. Landed cost is product cost plus freight. The cheapest eligible supplier is marked. Eligible means enabled, verified and published, in stock, and within the maximum delivery time.
      </p>
      <p className="text-sm">{products.length} products with more than one supplier · {withEligible} with an eligible supplier · {products.length - withEligible} with none</p>
      {products.length === 0 ? <p className="text-sm text-neutral-500">No product has more than one supplier listing yet.</p> : null}
      {products.map((p) => (
        <section key={p.productId} className="space-y-2 rounded-xl border p-4">
          <h2 className="font-bold">{p.title} {p.published ? null : <span className="text-xs font-normal text-neutral-500">(unpublished)</span>}</h2>
          <table className="w-full text-sm">
            <thead className="text-left text-neutral-500">
              <tr><th>Supplier</th><th className="text-right">Product</th><th className="text-right">Freight</th><th className="text-right">Landed</th><th>Delivery</th><th className="text-right">Reliability</th><th className="text-right">In stock</th><th>Status</th></tr>
            </thead>
            <tbody>
              {p.rows.map((r, i) => (
                <tr key={i} className={`border-t align-top ${r.cheapestEligible ? "font-semibold" : ""}`}>
                  <td className="py-1">{r.supplierName} ({r.supplierCode}){r.cheapestEligible ? " · cheapest eligible" : ""}</td>
                  <td className="text-right">{money(r.costCents)}</td>
                  <td className="text-right">{money(r.shippingCents)}</td>
                  <td className="text-right">{money(r.landedCents)}</td>
                  <td>{r.deliveryDaysMax === null ? "unknown" : `up to ${r.deliveryDaysMax} days`}</td>
                  <td className="text-right">{r.reliabilityScore.toFixed(2)}</td>
                  <td className="text-right">{r.inStockUnits}</td>
                  <td>{r.eligible ? "eligible" : `not eligible: ${r.reasons.join("; ")}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {p.cheapestEligibleCode === null ? <p className="text-xs text-red-700">No eligible supplier: this product cannot be fulfilled until one becomes eligible.</p> : null}
        </section>
      ))}
    </div>
  );
}
