"use client";

import { useState } from "react";
import { subscribeAction } from "@/app/account/actions";
import { money } from "@/lib/format";
import { SUBSCRIPTION_INTERVALS_DAYS, consentText, subscriptionPriceCents, type SubscriptionInterval } from "@/lib/subscriptions/logic";

/**
 * The consent checkbox shows the exact wording for the interval chosen. The server re-checks the
 * tick box and stores the wording it generated itself, so the browser cannot change the terms.
 */
export function SubscribeForm({ slug, variants }: { slug: string; variants: { id: string; optionLabel: string; priceCents: number }[] }) {
  const [interval, setInterval] = useState<SubscriptionInterval>(30);
  return (
    <form action={subscribeAction} className="space-y-3 rounded-xl border p-4 text-sm">
      <input type="hidden" name="slug" value={slug} />
      <p className="font-semibold">Subscribe and save</p>
      <label className="block">Option
        <select name="variantId" className="mt-1 w-full rounded border px-3 py-2">
          {variants.map((v) => (
            <option key={v.id} value={v.id}>{v.optionLabel} — {money(subscriptionPriceCents(v.priceCents))} per cycle</option>
          ))}
        </select>
      </label>
      <label className="block">Deliver every
        <select
          name="interval"
          value={interval}
          onChange={(e) => setInterval(Number(e.target.value) as SubscriptionInterval)}
          className="mt-1 w-full rounded border px-3 py-2"
        >
          {SUBSCRIPTION_INTERVALS_DAYS.map((d) => <option key={d} value={d}>{d} days</option>)}
        </select>
      </label>
      <label className="flex items-start gap-2">
        <input type="checkbox" name="consent" required className="mt-1" />
        <span>{consentText(interval)}</span>
      </label>
      <button className="btn-primary w-full">Subscribe every {interval} days</button>
    </form>
  );
}
