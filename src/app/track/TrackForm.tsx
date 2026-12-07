"use client";

import { useActionState } from "react";
import { TrackedOrderView } from "./TrackedOrderView";
import { OrderActions } from "./OrderActions";
import { trackOrderAction, type TrackState } from "./actions";

const initial: TrackState = { status: "idle" };

export function TrackForm({ prefillNumber = "" }: { prefillNumber?: string }) {
  const [state, formAction, pending] = useActionState(trackOrderAction, initial);
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <h1 className="text-2xl font-bold">Track your order</h1>
      <form action={formAction} className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
        <input name="number" defaultValue={prefillNumber} placeholder="Order number (SM-…)" className="rounded border px-3 py-2" required />
        <input name="email" type="email" placeholder="Email used at checkout" className="rounded border px-3 py-2" required />
        <button className="btn-primary" disabled={pending}>Find order</button>
      </form>
      {state.status === "invalid" || state.status === "not-found" ? <p className="text-neutral-600">No matching order. Check the number and email.</p> : null}
      {state.status === "throttled" ? <p className="text-neutral-600">Too many lookups from your connection. Wait 15 minutes and try again.</p> : null}
      {state.status === "found" ? <><TrackedOrderView order={state.order} /><OrderActions order={state.order} email={state.email} /></> : null}
    </div>
  );
}
