import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { money } from "@/lib/format";
import { refundAction } from "../actions";


export default async function AdminRefunds() {
  await requireAdmin();
  const [refunds0, orders] = await Promise.all([
    db.refund.findMany({ orderBy: { createdAt: "desc" }, take: 100 }),
    db.order.findMany({ where: { status: { in: ["PAID", "SUBMITTED_TO_SUPPLIER", "SHIPPED", "DELIVERED", "ON_HOLD"] } }, orderBy: { createdAt: "desc" }, take: 100 }),
  ]);
  const orderNo = new Map((await db.order.findMany({ where: { id: { in: refunds0.map((r) => r.orderId) } }, select: { id: true, number: true } })).map((o) => [o.id, o.number]));
  const refunds = refunds0.map((r) => ({ ...r, orderNumber: orderNo.get(r.orderId) ?? "" }));
  return (
    <div className="space-y-8">
      <h1 className="text-2xl font-bold">Refunds</h1>
      <section>
        <h2 className="mb-2 font-bold">Issue refund</h2>
        <div className="space-y-2">
          {orders.map((o) => (
            <form key={o.id} action={refundAction} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="w-48">{o.number} ({money(o.totalCents - o.refundedCents)} left)</span>
              <input type="hidden" name="orderId" value={o.id} />
              <input name="amount" type="number" step="0.01" min="0.01" placeholder="Amount $" className="w-28 rounded border px-2 py-1" required />
              <input name="reason" placeholder="Reason" className="w-56 rounded border px-2 py-1" />
              <button className="rounded border px-3 py-1">Refund</button>
            </form>
          ))}
        </div>
      </section>
      <section>
        <h2 className="mb-2 font-bold">History</h2>
        <ul className="text-sm">
          {refunds.map((r) => <li key={r.id}>{r.createdAt.toLocaleDateString("en-US")} · {r.orderNumber} · {money(r.amountCents)} · {r.reason ?? ""}</li>)}
        </ul>
      </section>
    </div>
  );
}
