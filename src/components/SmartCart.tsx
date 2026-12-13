import Link from "next/link";
import { money } from "@/lib/format";
import { inBulk, type SmartCartReport, type Suggestion } from "@/lib/storefront/smart-cart";
import { addToCartAction, smartCartApplyAction, smartCartSwapAction } from "@/app/actions";
import { ProductImage } from "./ProductImage";

const short = (t: string, n = 60) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);

function SwapOrView({ s }: { s: Extract<Suggestion, { kind: "cheaper" | "faster" }> }) {
  if (!s.swappable) {
    return <Link href={`/product/${s.alt.slug}`} className="inline-flex min-h-11 items-center rounded-full border border-ink px-4 text-sm font-bold hover:bg-ink hover:text-white">Choose options</Link>;
  }
  return (
    <form action={smartCartSwapAction}>
      <input type="hidden" name="from" value={s.line.variantId} />
      <input type="hidden" name="to" value={s.alt.variantId} />
      <button type="submit" className="inline-flex min-h-11 items-center rounded-full bg-ink px-4 text-sm font-bold text-white hover:bg-cobalt">Swap</button>
    </form>
  );
}

function Row({ s }: { s: Suggestion }) {
  if (s.kind === "duplicate") {
    return (
      <li className="py-3 text-sm">
        <p className="font-bold text-ink">{s.same ? "Same product twice" : "These two look almost the same"}</p>
        <p className="text-neutral-700">{short(s.a.title)}{s.same ? " is in your cart in two different options." : ` and ${short(s.b.title)}.`} Remove one below if that wasn't on purpose.</p>
      </li>
    );
  }
  if (s.kind === "complete") {
    return (
      <li className="flex items-center gap-3 py-3">
        <div className="h-14 w-14 shrink-0 overflow-hidden rounded-lg bg-neutral-100"><ProductImage src={s.pick.image} alt={s.pick.title} /></div>
        <div className="min-w-0 flex-1 text-sm">
          <p className="font-bold text-ink">Missing for your {s.project.title.toLowerCase()}: {s.role.toLowerCase()}</p>
          <p className="truncate text-neutral-700"><Link href={`/product/${s.pick.slug}`} className="hover:underline">{s.pick.title}</Link> · {money(s.pick.priceCents)}</p>
        </div>
        <form action={addToCartAction}>
          <input type="hidden" name="variantId" value={s.pick.variantId} />
          <button type="submit" className="inline-flex min-h-11 items-center rounded-full border border-ink px-4 text-sm font-bold hover:bg-ink hover:text-white">Add</button>
        </form>
      </li>
    );
  }
  const what = s.alt.match === "look-alike" ? "Similar item" : `Another ${s.alt.type ?? "option"}`;
  const headline = s.kind === "cheaper"
    ? `${what}, ${money(s.saveCents)} less`
    : `Arrives about ${s.daysSooner} days sooner${s.extraCents > 0 ? ` for ${money(s.extraCents)} more` : ", same price or less"}`;
  return (
    <li className="flex items-center gap-3 py-3">
      <div className="h-14 w-14 shrink-0 overflow-hidden rounded-lg bg-neutral-100"><ProductImage src={s.alt.image} alt={s.alt.title} /></div>
      <div className="min-w-0 flex-1 text-sm">
        <p className={`font-bold ${s.kind === "cheaper" ? "text-sale" : "text-cobalt"}`}>{headline}</p>
        <p className="truncate text-neutral-700">Instead of {short(s.line.title, 40)}: <Link href={`/product/${s.alt.slug}`} className="font-semibold text-ink hover:underline">{s.alt.title}</Link></p>
        <p className="text-xs text-neutral-600">{money(s.alt.priceCents)} each{s.alt.deliveryDaysMax ? ` · arrives in up to ${s.alt.deliveryDaysMax} days` : ""}</p>
      </div>
      <SwapOrView s={s} />
    </li>
  );
}

export function SmartCart({ report, status }: { report: SmartCartReport; status?: string | null }) {
  const { suggestions } = report;
  const cheaper = suggestions.filter((s) => inBulk(s) && s.kind === "cheaper").length;
  const faster = suggestions.filter((s) => inBulk(s) && s.kind === "faster").length;
  return (
    <section aria-labelledby="smart-cart-heading" className="rounded-2xl border-2 border-ink bg-white p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="smart-cart-heading" className="type-wide text-xl">Smart Cart</h2>
        <p className="text-xs text-neutral-600">Checked {report.checkedLines} {report.checkedLines === 1 ? "item" : "items"} against the live catalog</p>
      </div>
      {status ? <p role="status" className="mt-2 rounded-xl bg-paper px-3 py-2 text-sm font-semibold text-ink">{status}</p> : null}
      {suggestions.length === 0 ? (
        <p className="mt-2 text-sm text-neutral-700">Your cart already looks good: no cheaper look-alikes, faster options, duplicates or missing pieces found.</p>
      ) : (
        <ul className="mt-1 divide-y divide-neutral-200">{suggestions.map((s, i) => <Row key={i} s={s} />)}</ul>
      )}
      {cheaper > 1 || faster > 1 ? (
        <div className="mt-3 flex flex-wrap gap-2 border-t border-neutral-200 pt-3">
          {cheaper > 1 ? (
            <form action={smartCartApplyAction}><input type="hidden" name="mode" value="cheaper" />
              <button type="submit" className="inline-flex min-h-11 items-center rounded-full bg-volt px-4 text-sm font-bold text-ink">Lowest price: swap {cheaper} items, save {money(report.saveAllCents)}</button>
            </form>
          ) : null}
          {faster > 1 ? (
            <form action={smartCartApplyAction}><input type="hidden" name="mode" value="faster" />
              <button type="submit" className="inline-flex min-h-11 items-center rounded-full border border-ink px-4 text-sm font-bold">Fastest delivery: swap {faster} items</button>
            </form>
          ) : null}
        </div>
      ) : null}
      {report.suppliers > 1 ? <p className="mt-3 text-xs text-neutral-600">Your items ship from {report.suppliers} suppliers, so they may arrive in separate packages.</p> : null}
    </section>
  );
}
