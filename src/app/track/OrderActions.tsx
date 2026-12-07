"use client";

import { useActionState } from "react";
import type { TrackedOrder } from "@/lib/track/lookup";
import { requestCancellationAction, requestReturnAction, type ActionState } from "./actions";
import { RETURN_REASONS } from "@/lib/returns/rma";

function Msg({ s }: { s: ActionState }) {
  return s ? <p className={`rounded p-2 text-sm ${s.ok ? "bg-green-50 text-green-800" : "bg-red-50 text-red-700"}`} role="status">{s.message}</p> : null;
}

/** Cancel and return forms for a looked-up order. The number and email travel again so the server re-verifies. */
export function OrderActions({ order, email }: { order: TrackedOrder; email: string }) {
  const [cancelState, cancelAction, cancelPending] = useActionState(requestCancellationAction, null);
  const [returnState, returnAction, returnPending] = useActionState(requestReturnAction, null);
  return (
    <div className="space-y-4">
      {order.cancellation ? <p className="rounded bg-amber-50 p-3 text-sm">{order.cancellation.statusText}</p> : null}
      {order.canCancel ? (
        <form action={cancelAction} className="space-y-2 rounded-xl border p-4 text-sm">
          <h2 className="font-semibold">Cancel this order</h2>
          <p className="text-neutral-600">Possible until the order ships. You are refunded to your original payment method.</p>
          <input type="hidden" name="number" value={order.number} />
          <input type="hidden" name="email" value={email} />
          <input name="reason" maxLength={200} placeholder="Reason (optional)" className="w-full rounded border px-3 py-2" />
          <button className="rounded border border-red-300 px-3 py-2 text-red-700" disabled={cancelPending}>Request cancellation</button>
          <Msg s={cancelState} />
        </form>
      ) : null}
      {order.canReturn ? (
        <form action={returnAction} className="space-y-3 rounded-xl border p-4 text-sm">
          <h2 className="font-semibold">Request a return</h2>
          <input type="hidden" name="number" value={order.number} />
          <input type="hidden" name="email" value={email} />
          <fieldset className="space-y-1">
            <legend className="font-medium">Items to return</legend>
            {order.lines.map((l) => (
              <label key={l.id} className="flex items-center gap-2">
                <input type="checkbox" name="item" value={l.id} />
                <span className="flex-1">{l.title} ({l.option})</span>
                <input name={`qty_${l.id}`} type="number" min={1} max={l.quantity} defaultValue={l.quantity} className="w-16 rounded border px-2 py-1" aria-label={`Quantity of ${l.title}`} />
              </label>
            ))}
          </fieldset>
          <label className="block">Reason
            <select name="reason" required defaultValue="" className="mt-1 w-full rounded border px-3 py-2">
              <option value="" disabled>Choose…</option>
              {Object.entries(RETURN_REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label className="block">What happened (optional)
            <textarea name="details" maxLength={2000} rows={3} className="mt-1 w-full rounded border px-3 py-2" />
          </label>
          <label className="block">I would like
            <select name="preferred" defaultValue="REFUND" className="mt-1 w-full rounded border px-3 py-2">
              <option value="REFUND">A refund</option>
              <option value="REPLACEMENT">A replacement</option>
            </select>
          </label>
          <label className="block">Photo links (optional, up to 3, one per line, https only)
            <textarea name="photos" rows={2} maxLength={1600} placeholder="https://…" className="mt-1 w-full rounded border px-3 py-2" />
          </label>
          <button className="btn-primary" disabled={returnPending}>Submit return request</button>
          <Msg s={returnState} />
        </form>
      ) : null}
    </div>
  );
}
