"use client";

import { useActionState } from "react";
import { money } from "@/lib/format";
import { trackOrderAction, type TrackState } from "./actions";

const initial: TrackState = { status: "idle" };

export function TrackForm() {
  const [state, formAction, pending] = useActionState(trackOrderAction, initial);
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <h1 className="text-2xl font-bold">Track your order</h1>
      <form action={formAction} className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
        <input name="number" placeholder="Order number (SM-…)" className="rounded border px-3 py-2" required />
        <input name="email" type="email" placeholder="Email used at checkout" className="rounded border px-3 py-2" required />
        <button className="btn-primary" disabled={pending}>Find order</button>
      </form>
      {state.status === "invalid" || state.status === "not-found" ? <p className="text-neutral-600">No matching order. Check the number and email.</p> : null}
      {state.status === "throttled" ? <p className="text-neutral-600">Too many lookups from your connection. Wait 15 minutes and try again.</p> : null}
      {state.status === "found" ? (
        <div className="space-y-4 rounded-xl border p-5">
          <p className="font-semibold">Order {state.order.number} — {state.order.status.replaceAll("_", " ").toLowerCase()}</p>
          <ul className="text-sm">
            {state.order.items.map((i, idx) => <li key={idx}>{i.quantity} × {i.title} ({i.option})</li>)}
          </ul>
          <p className="text-sm">Total: {money(state.order.totalCents)}</p>
          {state.order.shipments.map((s, idx) => (
            <p key={idx} className="text-sm text-neutral-600">Shipment: {s.status.toLowerCase()}{s.trackingNumber ? ` · ${s.carrier ?? "Carrier"} ${s.trackingNumber}` : ""}</p>
          ))}
          <ul className="border-t pt-3 text-xs text-neutral-500">
            {state.order.timeline.map((e, idx) => <li key={idx}>{new Date(e.at).toLocaleString("en-US")} — {e.label}</li>)}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
