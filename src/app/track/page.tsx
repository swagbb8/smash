import { db } from "@/lib/db";
import { money } from "@/lib/format";


export default async function TrackPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const number = sp.number?.trim();
  const email = sp.email?.trim().toLowerCase();
  const order = number && email
    ? await db.order.findFirst({
        where: { number, email },
        include: { items: { include: { variant: { include: { product: true } } } }, supplierOrders: { include: { supplier: true } }, events: { orderBy: { createdAt: "desc" }, take: 10 } },
      })
    : null;
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <h1 className="text-2xl font-bold">Track your order</h1>
      <form className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
        <input name="number" placeholder="Order number (SM-…)" className="rounded border px-3 py-2" required />
        <input name="email" type="email" placeholder="Email used at checkout" className="rounded border px-3 py-2" required />
        <button className="btn-primary">Find order</button>
      </form>
      {number && email && !order ? <p className="text-neutral-600">No matching order. Check the number and email.</p> : null}
      {order ? (
        <div className="space-y-4 rounded-xl border p-5">
          <p className="font-semibold">Order {order.number} — {order.status.replaceAll("_", " ").toLowerCase()}</p>
          <ul className="text-sm">
            {order.items.map((i) => <li key={i.id}>{i.quantity} × {i.variant.product.title} ({i.variant.optionLabel})</li>)}
          </ul>
          <p className="text-sm">Total: {money(order.totalCents)}</p>
          {order.supplierOrders.map((s) => (
            <p key={s.id} className="text-sm text-neutral-600">Shipment: {s.status.toLowerCase()}{s.trackingNumber ? ` · ${s.carrier ?? "Carrier"} ${s.trackingNumber}` : ""}</p>
          ))}
          <ul className="border-t pt-3 text-xs text-neutral-500">
            {order.events.map((e) => <li key={e.id}>{e.createdAt.toLocaleString("en-US")} — {e.message}</li>)}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
