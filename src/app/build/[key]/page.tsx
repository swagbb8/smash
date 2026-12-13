import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { money } from "@/lib/format";
import { buildProject, clampBudget, projectFor } from "@/lib/build/projects";
import { ProductImage } from "@/components/ProductImage";
import { addBuildToCartAction, addToCartAction } from "@/app/actions";

export const dynamic = "force-dynamic";
type Search = Record<string, string | undefined>;

export async function generateMetadata({ params }: { params: Promise<{ key: string }> }): Promise<Metadata> {
  const t = projectFor((await params).key);
  return t ? { title: `${t.title} | Build Mode`, description: t.pitch } : {};
}

/** Swaps travel in the address (s.<role>=<productId>), so a project is saved and shared by its link. */
function swapsFrom(sp: Search) {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(sp)) if (k.startsWith("s.") && v && /^[a-z0-9]{8,40}$/i.test(v)) out[k.slice(2)] = v;
  return out;
}
function href(key: string, budget: number, swaps: Record<string, string>) {
  const q = new URLSearchParams({ budget: String(Math.round(budget / 100)) });
  for (const [r, id] of Object.entries(swaps)) q.set(`s.${r}`, id);
  return `/build/${key}?${q}`;
}

export default async function BuildProjectPage({ params, searchParams }: { params: Promise<{ key: string }>; searchParams: Promise<Search> }) {
  const { key } = await params;
  const t = projectFor(key);
  if (!t) notFound();
  const sp = await searchParams;
  const budget = clampBudget(t, Number(sp.budget) * 100);
  const swaps = swapsFrom(sp);
  const p = (await buildProject(db, key, budget, swaps))!;
  const presets = [0.5, 1, 2].map((m) => Math.round((t.defaultBudgetCents * m) / 100) * 100);
  const items = p.slots.filter((s) => s.pick);
  const over = p.totalCents > p.budgetCents;

  return (
    <div className="space-y-8">
      <nav aria-label="Breadcrumb" className="text-sm text-ink/70">
        <Link href="/build" className="inline-flex min-h-11 items-center hover:underline">Build Mode</Link>
        <span aria-hidden="true" className="px-2">/</span><span>{t.title}</span>
      </nav>

      <section className="grid gap-6 md:grid-cols-[minmax(0,1fr)_20rem] md:items-end">
        <div>
          <h1 className="type-wide text-[2.4rem] leading-[0.95] md:text-[3.4rem]">{t.title}</h1>
          <p className="mt-3 max-w-prose text-ink/80">{t.pitch}</p>
        </div>
        <form method="get" className="rounded-3xl border-2 border-ink p-4">
          <label htmlFor="budget" className="text-sm font-semibold">Budget</label>
          <div className="mt-1 flex items-center gap-2">
            <span className="text-2xl font-extrabold">$</span>
            <input id="budget" name="budget" type="number" inputMode="numeric" min={t.minBudgetCents / 100} max={5000} defaultValue={Math.round(budget / 100)} className="h-12 w-full rounded-xl border border-line px-3 text-2xl font-extrabold tabular-nums" />
            {Object.entries(swaps).map(([r, id]) => <input key={r} type="hidden" name={`s.${r}`} value={id} />)}
            <button className="min-h-12 rounded-full bg-ink px-5 font-extrabold text-white">Build</button>
          </div>
          <div className="mt-2 flex gap-2">
            {presets.map((c) => <Link key={c} href={href(key, c, swaps)} className={`inline-flex min-h-10 items-center rounded-full px-3 text-sm font-bold ${c === budget ? "bg-volt" : "bg-paper"}`}>{money(c)}</Link>)}
          </div>
        </form>
      </section>

      <section aria-label="Project total" className={`sticky top-16 z-10 flex flex-wrap items-center justify-between gap-3 rounded-3xl px-5 py-4 ${over ? "bg-sale text-white" : "bg-ink text-white"}`}>
        <p className="text-sm">
          <span className="block text-2xl font-extrabold tabular-nums">{money(p.totalCents)}</span>
          {items.length} items {money(p.itemsCents)}{p.shippingCents === null ? "" : p.shippingCents === 0 ? " · free shipping" : ` + shipping ${money(p.shippingCents)}`} · tax at checkout
        </p>
        <p className="text-sm font-semibold">{over ? `${money(p.totalCents - p.budgetCents)} over your ${money(p.budgetCents)}` : `${money(p.budgetCents - p.totalCents)} under your ${money(p.budgetCents)}`}</p>
        <form action={addBuildToCartAction}>
          {items.map((s) => <input key={s.role} type="hidden" name="variant" value={s.pick!.variantId} />)}
          <input type="hidden" name="back" value={href(key, budget, swaps)} />
          <button disabled={!items.length} className="min-h-12 rounded-full bg-volt px-6 font-extrabold text-ink disabled:opacity-50">Add all to cart</button>
        </form>
      </section>
      {p.missing.length ? <p role="status" className="rounded-2xl bg-paper p-4 text-sm">Not in the store yet: {p.missing.join(", ")}. The rest of the project is ready.</p> : null}

      <ol className="divide-y divide-line border-y border-line">
        {p.slots.map((s) => (
          <li key={s.role} className="grid gap-3 py-5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            {s.pick ? (
              <div className="flex gap-4">
                <Link href={`/product/${s.pick.slug}`} className="block h-24 w-24 shrink-0 overflow-hidden rounded-2xl bg-paper"><ProductImage src={s.pick.image} alt="" className="mix-blend-multiply" /></Link>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-cobalt">{s.role}{s.swapped ? " · your pick" : ""}{s.overBudget ? " · above its share" : ""}</p>
                  <Link href={`/product/${s.pick.slug}`} className="line-clamp-2 font-medium leading-snug hover:underline">{s.pick.title}</Link>
                  <div className="mt-1 flex items-center gap-3">
                    <span className="font-extrabold">{money(s.pick.priceCents)}</span>
                    <form action={addToCartAction}><input type="hidden" name="variantId" value={s.pick.variantId} /><input type="hidden" name="quantity" value="1" /><button className="min-h-10 rounded-full border border-ink px-3 text-sm font-bold">Add just this</button></form>
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-sm text-ink/70"><span className="block text-xs font-semibold text-cobalt">{s.role}{s.required ? "" : " (optional)"}</span>{s.required ? "No match in the store right now." : "Left out to stay on budget."}</p>
            )}
            {s.alternatives.length ? (
              <div>
                <p className="text-xs font-semibold text-ink/60">Swap for</p>
                <ul className="mt-1 space-y-1">
                  {s.alternatives.map((a) => (
                    <li key={a.productId}>
                      <Link href={href(key, budget, { ...swaps, [s.role]: a.productId })} className="flex min-h-11 items-center justify-between gap-3 rounded-xl px-2 hover:bg-paper" scroll={false}>
                        <span className="line-clamp-1 text-sm">{a.title}</span><span className="shrink-0 text-sm font-bold tabular-nums">{money(a.priceCents)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </li>
        ))}
      </ol>
      <p className="text-sm text-ink/70">Save or share this project: the address keeps your budget and every swap. Prices and stock are live, so a saved project may change.</p>
    </div>
  );
}
