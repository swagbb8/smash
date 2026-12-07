import { money } from "@/lib/format";
import type { TrackedOrder } from "@/lib/track/lookup";

/** Customer-facing order summary. Plain component (no hooks) so it renders on the server and in tests. */
export function TrackedOrderView({ order }: { order: TrackedOrder }) {
  return (
    <div className="space-y-4 rounded-xl border p-5">
      <p className="font-semibold">Order {order.number} — {order.statusText}</p>
      <ul className="text-sm">
        {order.items.map((i, idx) => <li key={idx}>{i.quantity} × {i.title} ({i.option})</li>)}
      </ul>
      <p className="text-sm">
        {order.shippingCents > 0 ? `Shipping ${money(order.shippingCents)} · ` : ""}{order.taxCents > 0 ? `Tax ${money(order.taxCents)} · ` : ""}Total: {money(order.totalCents)}
      </p>
      {order.refundedCents > 0 ? <p className="text-sm">Refunded {money(order.refundedCents)} of {money(order.totalCents)}</p> : null}
      {order.shipments.length === 0 ? <p className="text-sm text-neutral-600">Tracking not yet available</p> : null}
      {order.shipments.map((s, idx) => (
        <div key={idx} className="text-sm"><p>{s.statusText}</p><p className="text-neutral-600">{s.trackingText}</p></div>
      ))}
      {order.returns.map((r) => (
        <div key={r.number} className="rounded bg-neutral-50 p-3 text-sm">
          <p className="font-medium">Return {r.number}: {r.statusText}</p>
          {r.instructions ? <p className="whitespace-pre-line text-neutral-700">{r.instructions}</p> : null}
          {r.denyReason ? <p className="text-neutral-700">{r.denyReason}</p> : null}
          {r.refundCents > 0 ? <p className="text-neutral-700">Refunded {money(r.refundCents)}</p> : null}
        </div>
      ))}
      <ul className="border-t pt-3 text-xs text-neutral-500">
        {order.timeline.map((e, idx) => <li key={idx}>{new Date(e.at).toLocaleString("en-US")} — {e.text}</li>)}
      </ul>
    </div>
  );
}
