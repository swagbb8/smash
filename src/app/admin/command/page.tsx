import type { Metadata } from "next";
import Link from "next/link";
import { db } from "@/lib/db";
import { commandCenter, LINKS } from "@/lib/admin/command-center";
import { bankConnectAction, bankOpeningAction, cjPathAction, fundingModeAction, manualDistributionAction, masterPauseAction, payoutSettingsAction, supplierPaymentsAction, testAllAction, walletTopUpAction } from "./actions";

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
        <Tile label="Database" value={`${dbPct}% full`} sub={`${Math.round(c.dbBytes / 1048576)} MB of 1 GB free plan`} tone={dbPct > 75 ? "warn" : "plain"} />
      </section>

      <FundingModeSection b={c.business} />
      <MoneySection m={c.money} />
      {c.funding ? <FundingSection f={c.funding} /> : null}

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
          <label className="text-sm font-semibold">Wallet target ($, 0 = automatic)
            <input name="target" type="number" min="0" max="100000" step="1" defaultValue={Math.round((c.funding?.targetCents ?? 0) / 100)} className="mt-1 block h-11 w-28 rounded-xl border px-3" />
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

type Money = Awaited<ReturnType<typeof commandCenter>>["money"];
const field = "mt-1 block h-11 w-full rounded-xl border px-3";

function MoneySection({ m }: { m: Money }) {
  const e = m.earnings;
  const rows: [string, string][] = [
    ["Sales, last 30 days", $(e.revenue30dCents)],
    ["Estimated profit, 30 days", $(e.estimatedProfit30dCents)],
    ["Profit from the books", $(e.reconciledProfitCents)],
    ["Stripe settled", e.stripeAvailableCents === null ? "—" : $(e.stripeAvailableCents)],
    ["Stripe still settling", e.stripePendingCents === null ? "—" : $(e.stripePendingCents)],
    ["Supplier wallets", e.wallets.length ? e.wallets.map((w) => `${w.code.toUpperCase()} ${w.walletCents === null ? "unknown" : $(w.walletCents)}`).join(", ") : "—"],
    ["Money the business keeps", $(e.requiredCapitalCents)],
    ["Owed (bills, tax, disputes)", $(e.liabilitiesCents)],
    ["Already paid to you", $(e.distributedCents)],
    ["Sales (books)", $(e.books.salesCents)],
    ["Supplier costs", $(e.books.supplierCostsCents)],
    ["Shipping", $(e.books.shippingCents)],
    ["Payment fees", $(e.books.feesCents)],
    ["Sales tax owed", $(e.books.taxOwedCents)],
    ["Refunds and disputes", $(e.books.refundsCents + e.books.disputesCents)],
  ];
  const p = m.preview;
  const s = m.settings;
  return (
    <section id="money" aria-labelledby="money-h" className="space-y-4 rounded-2xl border p-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="money-h" className="font-extrabold">Money</h2>
        <span className="text-xs font-semibold text-neutral-600">{m.mode === "LIVE" ? "Real money" : "Test mode"}</span>
      </div>
      <div className={`rounded-2xl p-4 ${e.verified && e.eligibleCents > 0 ? "bg-emerald-50" : "bg-neutral-50"}`}>
        <p className="text-xs font-semibold text-neutral-600">You can take out</p>
        <p className="mt-1 text-3xl font-extrabold tabular-nums">{e.verified ? $(e.eligibleCents) : "Not verified"}</p>
        <p className="mt-1 text-xs text-neutral-600">{e.verified ? `${s.distributePct}% of what is left after holding back ${$(e.holds.reduce((n, h) => n + h.cents, 0))}` : e.reasons.join(". ")}</p>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
        {rows.map(([k, v]) => <div key={k}><dt className="text-xs text-neutral-600">{k}</dt><dd className="font-bold tabular-nums">{v}</dd></div>)}
      </dl>
      <details className="text-sm">
        <summary className="cursor-pointer font-semibold">What is held back</summary>
        <ul className="mt-2 space-y-1">{e.holds.map((h) => <li key={h.label} className="flex justify-between gap-3"><span>{h.label}</span><span className="tabular-nums">{$(h.cents)}</span></li>)}</ul>
        <p className="mt-2 text-xs text-neutral-500">Checkout holds: {m.checkoutHolds.count} ({$(m.checkoutHolds.cents)}). Books {m.sync?.syncedAt ? `synced ${ago(m.sync.syncedAt)}` : "not synced yet"}{m.sync?.reconciledAt ? `; Stripe difference ${$(m.sync.diffAvailableCents ?? 0)} settled, ${$(m.sync.diffPendingCents ?? 0)} settling` : ""}{m.sync?.unmatched ? `; ${m.sync.unmatched} to review` : ""}.</p>
      </details>

      <div className="rounded-2xl bg-neutral-50 p-4 text-sm">
        <p className="font-extrabold">Next payout: {p.blockers.length ? "none yet" : `${$(p.amountCents)} to the bank on your Stripe account`}</p>
        {p.blockers.length ? <p className="mt-1 text-neutral-700">{p.blockers[0]}</p> : null}
        {p.via === "manual" && e.verified && e.eligibleCents > 0 ? (
          <form action={manualDistributionAction} className="mt-3 space-y-2">
            <label className="block font-semibold">Amount you moved ($)<input name="amount" inputMode="decimal" defaultValue={(e.eligibleCents / 100).toFixed(2)} className={field} /></label>
            <label className="block font-semibold">Record it as<select name="kind" className={field}><option value="distribution">Distribution (profit paid to me)</option><option value="withdrawal">Withdrawal (money I took out)</option></select></label>
            <label className="flex items-center gap-2"><input type="checkbox" name="confirm" className="size-5" /> The money has actually arrived in my personal account</label>
            <button className="min-h-11 rounded-full bg-neutral-900 px-5 font-extrabold text-white">I moved it</button>
          </form>
        ) : null}
        {m.payouts.length ? <ul className="mt-3 space-y-1 text-xs text-neutral-600">{m.payouts.map((x) => <li key={x.id}>{x.createdAt.toLocaleDateString("en-US")}: {$(x.amountCents)} {x.kind === "MANUAL_DISTRIBUTION" ? "moved by you" : "Stripe payout"}, {x.status.toLowerCase().replace("_", " ")}</li>)}</ul> : null}
      </div>

      <details className="text-sm">
        <summary className="cursor-pointer font-semibold">Payout settings {s.enabled ? "(automatic payouts on)" : "(automatic payouts off)"}</summary>
        <form action={payoutSettingsAction} className="mt-3 grid grid-cols-2 gap-3">
          <label className="font-semibold">How often<select name="frequency" defaultValue={s.frequency} className={field}><option value="DAILY">Daily</option><option value="WEEKLY">Weekly</option><option value="MONTHLY">Monthly</option></select></label>
          <label className="font-semibold">Your share (%)<input name="pct" type="number" min="0" max="100" defaultValue={s.distributePct} className={field} /></label>
          <label className="font-semibold">Smallest payout ($)<input name="min" inputMode="decimal" defaultValue={(s.minPayoutCents / 100).toFixed(2)} className={field} /></label>
          <label className="font-semibold">Largest payout ($)<input name="max" inputMode="decimal" defaultValue={(s.maxPayoutCents / 100).toFixed(2)} className={field} /></label>
          <label className="font-semibold">Always keep ($)<input name="keep" inputMode="decimal" defaultValue={(s.minRetainedCents / 100).toFixed(2)} className={field} /></label>
          <label className="font-semibold">Monthly running costs ($)<input name="running" inputMode="decimal" defaultValue={(s.monthlyOperatingCents / 100).toFixed(2)} className={field} /></label>
          <label className="col-span-2 font-semibold">The bank on my Stripe account is<select name="goesTo" defaultValue={s.stripePayoutGoesTo} className={field}><option value="BUSINESS_BANK">My business bank (payouts stay business money)</option><option value="PERSONAL">My personal account (payouts are paid to me)</option></select></label>
          <label className="font-semibold">Business bank name<input name="businessLabel" defaultValue={s.businessBankLabel ?? ""} placeholder="e.g. Chase business" className={field} /></label>
          <label className="font-semibold">Personal account name<input name="personalLabel" defaultValue={s.personalAccountLabel ?? ""} placeholder="e.g. Chase personal" className={field} /></label>
          <label className="col-span-2 flex items-center gap-2 font-semibold"><input type="checkbox" name="enabled" defaultChecked={s.enabled} className="size-5" /> Pay me automatically</label>
          {!s.authorizedAt ? <label className="col-span-2 font-semibold">To turn it on, type AUTHORIZE<input name="confirm" autoComplete="off" className={field} /></label> : null}
          <label className="col-span-2 font-semibold">Admin password<input name="password" type="password" autoComplete="current-password" className={field} /></label>
          <button className="col-span-2 min-h-11 rounded-full bg-neutral-900 px-5 font-extrabold text-white">Save payout settings</button>
          <p className="col-span-2 text-xs text-neutral-500">Payouts go only to the bank already verified on your Stripe account. SMASH never changes bank details. Automatic payouts need Stripe&apos;s payout schedule set to manual{m.payoutSchedule ? ` (now: ${m.payoutSchedule})` : ""}.</p>
        </form>
      </details>

      <details className="text-sm">
        <summary className="cursor-pointer font-semibold">Record a CJ wallet top-up</summary>
        <form action={walletTopUpAction} className="mt-3 grid grid-cols-2 gap-3">
          <label className="font-semibold">Amount ($)<input name="amount" inputMode="decimal" className={field} /></label>
          <label className="font-semibold">Paid from<select name="from" className={field}><option value="bank">Business bank</option><option value="owner">My own money</option></select></label>
          <button className="col-span-2 min-h-11 rounded-full bg-neutral-100 px-5 font-extrabold">Record top-up</button>
        </form>
      </details>
    </section>
  );
}

type FundingView = NonNullable<Awaited<ReturnType<typeof commandCenter>>["funding"]>;

function FundingSection({ f }: { f: FundingView }) {
  const rows: [string, string][] = [
    ["CJ wallet", f.walletCents === null ? "Not read yet" : `${$(f.walletCents)} (checked ${ago(f.checkedAt)})`],
    ["Supplier payments due", $(f.owedCents)],
    ["Payments not confirmed yet", $(f.unknownCents)],
    ["Held for open checkouts", $(f.reservationsCents)],
    ["Reserve you keep", $(f.reserveCents)],
    ["Average spend a day (7 / 14 / 30 days)", `${$(f.avg.d7)} / ${$(f.avg.d14)} / ${$(f.avg.d30)}`],
  ];
  const low = f.usableCents !== null && f.usableCents < 0;
  return (
    <section aria-labelledby="funding-h" className="space-y-3 rounded-2xl border p-4">
      <h2 id="funding-h" className="font-extrabold">Supplier funding</h2>
      <div className={`rounded-2xl p-4 ${low ? "bg-amber-50 ring-1 ring-amber-300" : "bg-neutral-50"}`}>
        <p className="text-xs font-semibold text-neutral-600">Usable for new orders</p>
        <p className="mt-1 text-3xl font-extrabold tabular-nums">{f.usableCents === null ? "Unknown" : $(f.usableCents)}</p>
        {f.topUpToTargetCents ? <p className="mt-1 text-xs text-neutral-600">Add {$(f.topUpToTargetCents)} to reach your {$(f.targetCents)} target.</p> : null}
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
        {rows.map(([k, v]) => <div key={k}><dt className="text-xs text-neutral-600">{k}</dt><dd className="font-bold tabular-nums">{v}</dd></div>)}
      </dl>
      {f.forecast ? (
        <ul className="space-y-1 text-sm">
          {f.scenarios.map((s) => <li key={s.label} className="flex justify-between gap-3"><span>{s.label}</span><span className="font-bold tabular-nums">{s.days === null ? "—" : `${s.days} day${s.days === 1 ? "" : "s"}`}</span></li>)}
        </ul>
      ) : null}
      <p className="text-xs text-neutral-500">{f.forecastNote}</p>
      <a href={f.topUpUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center rounded-full bg-neutral-900 px-5 text-sm font-extrabold text-white">Open CJ wallet</a>
      <p className="text-xs text-neutral-500">CJ has no way for SMASH to add money for you, so top-ups are done in CJ.</p>
    </section>
  );
}

type BusinessView = Awaited<ReturnType<typeof commandCenter>>["business"];
const MODES = [
  { id: "SELF_FUNDING", title: "Self-funding (recommended)", text: "Card-billed suppliers are paid only with verified business money: the Stripe card's balance or the business bank's balance read from the bank. If there isn't enough yet, orders wait for settled sales and go out by themselves. Never your personal money." },
  { id: "FUNDED_AUTOMATIC", title: "Funded automatic", text: "Like self-funding, plus an operating float you approve, so orders go out right away and settled sales refill it." },
  { id: "MANUAL", title: "Manual", text: "Every supplier order and payment waits for your approval." },
] as const;

function FundingModeSection({ b }: { b: BusinessView }) {
  const f = b.funds;
  return (
    <section aria-labelledby="mode-h" className="space-y-3 rounded-2xl border p-4">
      <h2 id="mode-h" className="font-extrabold">How suppliers get paid</h2>
      <div className={`rounded-2xl p-4 ${f.verifiedCents === null && !f.floatCents ? "bg-amber-50 ring-1 ring-amber-300" : "bg-neutral-50"}`}>
        <p className="text-xs font-semibold text-neutral-600">Business money SMASH may use for card-billed suppliers</p>
        <p className="mt-1 text-3xl font-extrabold tabular-nums">{f.verifiedCents === null && !f.floatCents ? "Not verified" : $(Math.max(0, f.availableCents))}</p>
        <p className="mt-1 text-xs text-neutral-600">{f.sourceName ? `${f.sourceName}, checked ${ago(f.checkedAt)}` : "No verified balance: connect the bank (read-only) or the Stripe card. The books alone never approve spending."}{f.floatCents ? `; approved float left ${$(f.floatCents)}` : ""}; reserve {$(f.reserveCents)}.</p>
        {b.waiting ? <p className="mt-2 text-sm font-semibold text-amber-800">{b.waiting} order{b.waiting === 1 ? " is" : "s are"} waiting for business money.</p> : null}
      </div>
      <ol className="list-decimal space-y-1 pl-5 text-xs text-neutral-700">
        <li>Sales money through the Stripe card (Issuing): {b.issuing?.status === "CONNECTED" ? `connected, ${$(b.issuing.availableCents ?? 0)} on the card` : "not available yet (Stripe has to approve Issuing)"}{b.cards.length ? `; cards ${b.cards.map((c) => `${c.supplierCode} ••${c.last4}`).join(", ")}` : ""}</li>
        <li>Verified business bank: {b.bank?.status === "CONNECTED" ? `${b.bank.accountName ?? "connected"}, checked ${ago(b.bank.checkedAt)}` : b.bank?.status === "ERROR" ? `error: ${b.bank.lastError}` : "not connected"}</li>
        <li>Your approved float (Funded automatic)</li>
        <li>Otherwise the order waits for settled sales; customers see the expected date before paying</li>
        <li>Orders still waiting after {b.settings.maxFundingWaitDays} days are sent to you to fund or refund</li>
      </ol>
      <form action={fundingModeAction} className="space-y-2 text-sm">
        {MODES.map((m) => (
          <label key={m.id} className="flex gap-3 rounded-xl border p-3">
            <input type="radio" name="mode" value={m.id} defaultChecked={b.settings.fundingMode === m.id} className="mt-1 size-5" />
            <span><span className="font-bold">{m.title}</span><span className="mt-0.5 block text-neutral-700">{m.text}</span></span>
          </label>
        ))}
        <label className="block font-semibold">Card on file at suppliers<select name="card" defaultValue={b.settings.supplierCardSource} className="mt-1 block h-11 w-full rounded-xl border px-3"><option value="BUSINESS_DEBIT">Business debit card (from the business bank)</option><option value="CREDIT_CARD">Business credit card</option><option value="ISSUING">Stripe card funded from sales (if Stripe approves Issuing)</option></select></label>
        <label className="block font-semibold">Operating float for Funded automatic ($)<input name="float" inputMode="decimal" defaultValue={b.settings.fundedFloatCents ? (b.settings.fundedFloatCents / 100).toFixed(2) : ""} className="mt-1 block h-11 w-full rounded-xl border px-3" /></label>
        <label className="block font-semibold">For Funded automatic, type APPROVE<input name="confirm" autoComplete="off" className="mt-1 block h-11 w-full rounded-xl border px-3" /></label>
        <label className="block font-semibold">Admin password<input name="password" type="password" autoComplete="current-password" className="mt-1 block h-11 w-full rounded-xl border px-3" /></label>
        <button className="min-h-11 rounded-full bg-neutral-900 px-5 font-extrabold text-white">Save</button>
      </form>
      {!b.hasOpening ? (
        <details className="text-sm">
          <summary className="cursor-pointer font-semibold">Count money already in the business bank</summary>
          <form action={bankOpeningAction} className="mt-2 space-y-2">
            <p className="text-neutral-700">Once only. Enter today&apos;s business bank balance so it can pay suppliers. Leave it out if that money isn&apos;t for the store.</p>
            <label className="block font-semibold">Business bank balance ($)<input name="amount" inputMode="decimal" className="mt-1 block h-11 w-full rounded-xl border px-3" /></label>
            <label className="block font-semibold">Admin password<input name="password" type="password" autoComplete="current-password" className="mt-1 block h-11 w-full rounded-xl border px-3" /></label>
            <button className="min-h-11 rounded-full bg-neutral-100 px-5 font-extrabold">Record balance</button>
          </form>
        </details>
      ) : null}
      <details className="text-sm">
        <summary className="cursor-pointer font-semibold">Connect the business bank (read-only)</summary>
        <form action={bankConnectAction} className="mt-2 space-y-2">
          <p className="text-neutral-700">Mercury business banking: create a read-only API token in Mercury (Settings, API tokens) and paste it here. SMASH only reads the balance; it cannot move money with a read-only token.</p>
          <label className="block font-semibold">Mercury read-only token<input name="token" type="password" autoComplete="off" className="mt-1 block h-11 w-full rounded-xl border px-3" /></label>
          <label className="block font-semibold">Account ID (optional; default is the first checking account)<input name="accountId" autoComplete="off" className="mt-1 block h-11 w-full rounded-xl border px-3" /></label>
          <label className="block font-semibold">Admin password<input name="password" type="password" autoComplete="current-password" className="mt-1 block h-11 w-full rounded-xl border px-3" /></label>
          <button className="min-h-11 rounded-full bg-neutral-900 px-5 font-extrabold text-white">Connect bank</button>
        </form>
      </details>
      <details className="text-sm">
        <summary className="cursor-pointer font-semibold">How CJ is paid ({b.settings.cjPaymentPath === "CJ_AUTO_PAY" ? `CJ Auto Payment, ${b.settings.cjAutoPaySource === "CARD" ? "card" : "wallet"}` : "SMASH from the wallet"})</summary>
        <form action={cjPathAction} className="mt-2 space-y-2">
          <label className="flex gap-3 rounded-xl border p-3"><input type="radio" name="path" value="SMASH_WALLET" defaultChecked={b.settings.cjPaymentPath !== "CJ_AUTO_PAY"} className="mt-1 size-5" /><span><b>SMASH pays from the CJ wallet</b><span className="block text-neutral-700">Each funded order is paid right away from the wallet you keep topped up.</span></span></label>
          <label className="flex gap-3 rounded-xl border p-3"><input type="radio" name="path" value="CJ_AUTO_PAY" defaultChecked={b.settings.cjPaymentPath === "CJ_AUTO_PAY"} className="mt-1 size-5" /><span><b>CJ Auto Payment</b><span className="block text-neutral-700">SMASH puts each funded order in your CJ cart; CJ pays cart orders once a day at your chosen time with the wallet or the card bound in CJ. Turn it on in My CJ: Settings, Account Security, Auto Payment. SMASH never pays these itself, so nothing is paid twice.</span></span></label>
          <label className="block font-semibold">CJ Auto Payment uses<select name="source" defaultValue={b.settings.cjAutoPaySource} className="mt-1 block h-11 w-full rounded-xl border px-3"><option value="WALLET">The CJ wallet</option><option value="CARD">The card bound in CJ (business card or Stripe card)</option></select></label>
          <label className="block font-semibold">Admin password<input name="password" type="password" autoComplete="current-password" className="mt-1 block h-11 w-full rounded-xl border px-3" /></label>
          <button className="min-h-11 rounded-full bg-neutral-900 px-5 font-extrabold text-white">Save</button>
          <p className="text-xs text-neutral-500">Emergency pause stops SMASH adding orders to the cart, but orders already in your CJ cart are paid by CJ on schedule: switch Auto Payment off in My CJ during a pause.</p>
        </form>
      </details>
    </section>
  );
}
