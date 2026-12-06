import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { money } from "@/lib/format";
import { submitOrderAction } from "../actions";


export default async function AdminOrders({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  await requireAdmin();
  const sp = await searchParams;
  const orders = await db.order.findMany({
    where: { status: { not: "PENDING_PAYMENT" } },
    orderBy: { createdAt: "desc" },
    take: 100,
    include: { supplierOrders: { include: { supplier: true } }, items: true },
  });
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Orders</h1>
      {sp.msg ? <p className="rounded bg-neutral-100 p-3 text-sm">{sp.msg}</p> : null}
      <table className="w-full text-sm">
        <thead className="text-left text-neutral-500"><tr><th>Order</th><th>Status</th><th>Total</th><th>Supplier orders</th><th></th></tr></thead>
        <tbody>
          {orders.map((o) => (
            <tr key={o.id} className="border-t align-top">
              <td className="py-2">{o.number}<br /><span className="text-xs text-neutral-500">{o.email}</span></td>
              <td>{o.status.replaceAll("_", " ").toLowerCase()}</td>
              <td>{money(o.totalCents)}</td>
              <td className="text-xs">
                {o.supplierOrders.map((s) => `${s.supplier.code}: ${s.status.toLowerCase()}${s.trackingNumber ? ` (${s.trackingNumber})` : ""}${s.flaggedAt ? " NEEDS ATTENTION" : ""}`).join("; ") || "—"}
              </td>
              <td>
                {o.status === "PAID" || o.status === "ON_HOLD" || o.supplierOrders.some((s) => s.flaggedAt) ? (
                  <form action={submitOrderAction}>
                    <input type="hidden" name="orderId" value={o.id} />
                    <button className="underline">Submit to supplier</button>
                  </form>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
