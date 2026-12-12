import type { Metadata } from "next";
import Link from "next/link";
import { db } from "@/lib/db";
import { commandCenter, LINKS } from "@/lib/admin/command-center";
import { masterPauseAction, supplierPaymentsAction, testAllAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Command center", robots: { index: false } };

const $ = (c: number) => `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const ago = (d: Date | null) => {
  if (!d) return "never";
  const m = Math.round((Date.now() - d.getTime()) / 60_000);
  return m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

function Tile({ label, value, sub, tone = "plain" }: { label: string; value: string; sub?: string; tone?: "plain" | "good" | "warn" }) {
  return (
    <div className={`rounded-2xl p-4 ${tone === "warn" ? "bg-amber-50 ring-1 ring-amber-300" : tone === "good" ? "bg-emerald-50" : "bg-neutral-50"}`}>
      <p className="text-xs font-semibold text-neutral-600">{label}</p>
      <p className="mt-1 text-2xl font-extrabold tabular-nums text-neutral-900">{value}</p>
      {sub ? <p className="mt-0.5 text-xs text-neutral-600">{sub}</p> : null}
    </div>
  );
}

export default async function CommandPage({ searchParams }: { searchParams: Promise<{ tested?: string; msg?: string }> }) {
  const sp = await searchParams;
  const c = await commandCenter(db);
  const lastTest = sp.tested ? await db.auditLog.findFirst({ where: { action: "command.test-all" }, orderBy: { createdAt: "desc" } }) : null;
  const tests = (lastTest?.detail as { results?: { name: string; ok: boolean; note: string }[] } | null)?.results ?? [];
  const dbPct = Math.round((c.dbBytes / c.dbCapBytes) * 100);
  const waitingOrders = (c.orders.PAID ?? 0) + (c.orders.ON_HOLD ?? 0) + (c.orders.AWAITING_APPROVAL ?? 0);

  return (
    <div className="mx-auto max-w-2xl space-y-6 pb-10">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-extrabold">Command center</h1>
        <form action={masterPauseAction}>
          <input type="hidden" name="on" value={c.killed ? "0" : "1"} />
          <button className={`min-h-11 rounded-full px-4 text-sm font-extrabold ${c.killed ? "bg-emerald-600 text-white" : "bg-red-600 text-white"}`}>
            {c.killed ? "Resume everything" : "Emergency pause"}
          </button>
        </form>
      </div>
      {c.killed ? <p role="status" className="rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-800">Paused: no imports, supplier orders or payments run until you resume.</p> : null}
      {sp.msg ? <p role="status" className="rounded-xl bg-neutral-100 p-3 text-sm font-semibold">{sp.msg}</p> : null}

      {c.actions.length ? (
        <section aria-labelledby="todo" className="space-y-2">
          <h2 id="todo" className="text-sm font-extrabold text-neutral-700">Needs you</h2>
          {c.actions.map((a) => (
            <div key={a.id} className="rounded-2xl border-2 border-neutral-900 p-4">
              <p className="font-extrabold">{a.title}</p>
              <p className="mt-1 text-sm text-neutral-700">{a.why}</p>
              <a href={a.href} {...(a.external ? { target: "_blank", rel: "noreferrer" } : {})} className="mt-3 inline-flex min-h-11 items-center rounded-full bg-neutral-900 px-5 text-sm font-extrabold text-white">{a.button}</a>
            </div>
          ))}
        </section>
      ) : <p className="rounded-2xl bg-emerald-50 p-4 text-sm font-semibold text-emerald-900">Nothing needs you right now.</p>}

      <section aria-label="Store" className="grid grid-cols-2 gap-3">
        <Tile label="Live products" value={c.liveProducts.toLocaleString("en-US")} sub={`${c.newToday.toLocaleString("en-US")} new in 24 h`} />
        <Tile label="Suppliers connected" value={`${c.suppliers.connected} of ${c.suppliers.all}`} />
        <Tile label="Orders waiting" value={String(waitingOrders)} sub={`${c.orders.SHIPPED ?? 0} shipped, ${c.orders.DELIVERED ?? 0} delivered`} />
        <Tile label="Supplier payments due" value={$(c.owed.cents)} sub={`${c.owed.count} order${c.owed.count === 1 ? "" : "s"}`} tone={c.owed.count ? "warn" : "plain"} />
        <Tile label="CJ wallet" value={c.cjWalletCents === null ? "Not read yet" : $(c.cjWalletCents)} sub={`checked ${ago(c.cjWalletCheckedAt)}`} tone={c.cjWalletCents !== null && c.cjWalletCents < c.reserveCents + c.owed.cents ? "warn" : "plain"} />
        <Tile label="Last 30 days" value={$(c.last30.profitCents)} sub={`estimated profit on ${$(c.last30.revenueCents)} sales`} />
        <Tile label="Payments" value={c.stripeMode === "none" ? "Not set" : c.liveCheckout ? "Live" : `Stripe ${c.stripeMode}`} sub={c.liveCheckout ? "taking real money" : "no real charges"} />
        <Tile label="Stripe settled" value={c.stripe ? $(c.stripe.availableCents) : "—"} sub={c.stripe ? `${$(c.stripe.pendingCents)} still settling` : "connect Stripe to see this"} />
        <Tile label="Safe to take out" value={c.safeToTakeCents === null ? "—" : $(c.safeToTakeCents)} sub={`after holding back ${$(c.holdBackCents)} for refunds and supplier bills`} tone={c.safeToTakeCents ? "good" : "plain"} />
        <Tile label="Database" value={`${dbPct}% full`} sub={`${Math.round(c.dbBytes / 1048576)} MB of 1 GB free plan`} tone={dbPct > 75 ? "warn" : "plain"} />
      </section>

      <section aria-labelledby="buttons" className="space-y-2">
        <h2 id="buttons" className="text-sm font-extrabold text-neutral-700">Buttons</h2>
        <div className="grid grid-cols-2 gap-2">
          <form action={testAllAction}><button className="min-h-12 w-full rounded-2xl bg-neutral-900 px-3 text-sm font-extrabold text-white">Test all connections</button></form>
          <a href={LINKS.githubImport} target="_blank" rel="noreferrer" className="flex min-h-12 items-center justify-center rounded-2xl bg-neutral-900 px-3 text-center text-sm font-extrabold text-white">Run product import</a>
          <Link href="/admin/finance" className="flex min-h-12 items-center justify-center rounded-2xl bg-neutral-100 px-3 text-sm font-extrabold">Check profit</Link>
          <Link href="/admin/automation#alerts" className="flex min-h-12 items-center justify-center rounded-2xl bg-neutral-100 px-3 text-sm font-extrabold">Problems ({c.openAlerts})</Link>
        </div>
        {tests.length ? (
          <ul className="divide-y rounded-2xl border text-sm" aria-label="Connection test results">
            {tests.map((t) => <li key={t.name} className="flex justify-between gap-3 px-4 py-2.5"><span className="font-semibold">{t.ok ? "✅" : "❌"} {t.name}</span><span className="text-right text-neutral-600">{t.note}</span></li>)}
          </ul>
        ) : null}
        <p className="text-xs text-neutral-500">Run product import opens GitHub. Tap <b>Run workflow</b>, then the green <b>Run workflow</b> button.</p>
      </section>

      <section aria-labelledby="pay" className="rounded-2xl border p-4">
        <h2 id="pay" className="font-extrabold">Pay suppliers automatically</h2>
        <p className="mt-1 text-sm text-neutral-700">When on, each paid customer order is paid to CJ from your CJ wallet, within your per-order and daily limits. It checks CJ first so an order is never paid twice. If the wallet would drop below the reserve, orders wait and checkout pauses until you top up.</p>
        <form action={supplierPaymentsAction} className="mt-3 flex flex-wrap items-end gap-3">
          <label className="text-sm font-semibold">Keep in wallet ($)
            <input name="reserve" type="number" min="0" max="10000" step="1" defaultValue={Math.round(c.reserveCents / 100)} className="mt-1 block h-11 w-28 rounded-xl border px-3" />
          </label>
          <input type="hidden" name="autoPay" value={c.autoPay ? "0" : "1"} />
          <button className={`min-h-11 rounded-full px-5 text-sm font-extrabold ${c.autoPay ? "bg-neutral-200" : "bg-neutral-900 text-white"}`}>{c.autoPay ? "Turn auto-pay off" : "Turn auto-pay on"}</button>
        </form>
        <p className="mt-2 text-xs text-neutral-500">Now: {c.autoPay ? "on" : "off"}. Supplier orders themselves are {c.supplierOrders ? "on" : "off"} (Settings).</p>
      </section>

      <section aria-labelledby="jobs" className="rounded-2xl border p-4 text-sm">
        <h2 id="jobs" className="font-extrabold">Automation</h2>
        <p className="mt-1 text-neutral-700">Nightly import: {c.nightlyRanAt ? `ran ${ago(c.nightlyRanAt)}` : "not running yet (needs the GitHub secrets)"}.</p>
        <ul className="mt-2 grid grid-cols-2 gap-1">
          {c.jobs.map((j) => <li key={j.job}>{j.paused ? "⏸" : j.lastStatus === "FAILED" || j.lastStatus === "DEAD" ? "⚠️" : "•"} {j.job}: {ago(j.lastSuccessAt)}</li>)}
        </ul>
        <p className="mt-2 text-xs text-neutral-500">Scheduled jobs run on the production host. Preview deploys don&apos;t run them.</p>
      </section>
    </div>
  );
}
