import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { getControls } from "@/lib/runtime";
import { JOB_NAMES } from "@/lib/automation/cycle";
import { ensureJobState } from "@/lib/automation/jobs";
import { getAutomationSettings } from "@/lib/automation/limits";
import { activitySummary, costSummary, healthSummary, importEtas, type StartupRecovery } from "@/lib/automation/dashboard";
import { ownerTime, relativeTime } from "@/lib/automation/time";
import { collectAlerts } from "@/lib/ops/alerts";
import LiveSummary from "./LiveSummary";
import {
  ackAlertAction, approveOrderAction, clearOverrideAction, killSwitchAction, liftSuspensionAction, pauseJobAction,
  reenableProductAction, retryDeadJobAction, retrySupplierJobAction, runJobNowAction, saveLimitsAction,
} from "./actions";

export const dynamic = "force-dynamic";

const TONES = { green: "bg-green-100 text-green-900", amber: "bg-amber-100 text-amber-950", red: "bg-red-600 text-white", blue: "bg-blue-100 text-blue-900", grey: "bg-neutral-200 text-neutral-800" } as const;
function Badge({ tone, children }: { tone: keyof typeof TONES; children: React.ReactNode }) {
  return <span className={`inline-block whitespace-nowrap rounded px-2 py-0.5 text-xs font-semibold ${TONES[tone]}`}>{children}</span>;
}
/** "Dec 7, 2:05 PM (3 min ago)" in the owner's time zone, or a plain fallback. */
function When({ d, empty = "Not run yet" }: { d: Date | null | undefined; empty?: string }) {
  if (!d) return <span className="text-neutral-500">{empty}</span>;
  return <span title={d.toISOString()}>{ownerTime(d)} <span className="text-neutral-500">({relativeTime(d)})</span></span>;
}
const money = (c: number) => `$${(c / 100).toFixed(2)}`;
const SEVERITY: Record<string, { tone: keyof typeof TONES; label: string }> = {
  needs_attention: { tone: "red", label: "Needs attention" }, critical: { tone: "red", label: "Needs attention" },
  warning: { tone: "amber", label: "Warning" }, info: { tone: "blue", label: "Info" },
};
const RUN_STATUS: Record<string, { tone: keyof typeof TONES; label: string }> = {
  SUCCEEDED: { tone: "green", label: "Succeeded" }, FAILED: { tone: "amber", label: "Failed" }, RUNNING: { tone: "blue", label: "Running" },
  ABANDONED: { tone: "red", label: "Abandoned (process died)" }, SKIPPED: { tone: "grey", label: "Skipped" },
};

export default async function AutomationPage({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  await requireAdmin();
  const sp = await searchParams;
  for (const j of JOB_NAMES) await ensureJobState(db, j);
  const now = new Date();
  const [controls, settings, states, runs, alerts, opsAlerts, held, hidden, suppliers, supplierJobs, etas, costs, activity, health, workerBeat] = await Promise.all([
    getControls(),
    getAutomationSettings(db),
    db.jobState.findMany({ where: { job: { in: JOB_NAMES } }, orderBy: { job: "asc" } }),
    db.jobRun.findMany({ where: { job: { in: JOB_NAMES } }, orderBy: { startedAt: "desc" }, take: 25 }),
    db.automationAlert.findMany({ where: { resolvedAt: null }, orderBy: [{ lastSeenAt: "desc" }], take: 50 }),
    collectAlerts(db).catch(() => []),
    db.order.findMany({ where: { status: "AWAITING_APPROVAL" }, select: { id: true, number: true, totalCents: true, createdAt: true }, orderBy: { createdAt: "asc" }, take: 50 }),
    db.productHold.findMany({ orderBy: { hiddenAt: "desc" }, take: 50 }),
    db.supplier.findMany({ include: { reliability: true }, orderBy: { code: "asc" } }),
    db.supplierJobState.findMany({ where: { OR: [{ deadLetteredAt: { not: null } }, { consecutiveFailures: { gt: 0 } }] } }),
    importEtas(db),
    costSummary(db),
    activitySummary(db),
    healthSummary(db),
    db.opsHeartbeat.findUnique({ where: { name: "worker" } }),
  ]);
  const holds = await db.orderApproval.findMany({ where: { orderId: { in: held.map((h) => h.id) } } });
  const holdBy = new Map(holds.map((h) => [h.orderId, h]));
  const hiddenTitles = new Map((await db.product.findMany({ where: { id: { in: hidden.map((h) => h.productId) } }, select: { id: true, title: true } })).map((p) => [p.id, p.title]));
  const startup = ((workerBeat?.meta ?? {}) as { startup?: StartupRecovery | null }).startup ?? null;
  const jobsOn = (settings.jobEnabled ?? {}) as Record<string, boolean>;

  const jobStatus = (s: (typeof states)[number]) =>
    s.deadLetteredAt ? <Badge tone="red">Stopped after repeated failures</Badge>
      : s.leaseExpiresAt && s.leaseExpiresAt > now ? <Badge tone="blue">Running</Badge>
      : s.paused ? <Badge tone="grey">Paused</Badge>
      : s.consecutiveFailures > 0 ? <Badge tone="amber">Retrying ({s.consecutiveFailures} failure{s.consecutiveFailures === 1 ? "" : "s"})</Badge>
      : s.lastStatus === "SUCCEEDED" ? <Badge tone="green">OK</Badge>
      : <Badge tone="grey">Not run yet</Badge>;

  return (
    <div className="space-y-8">
      <h1 className="text-2xl font-bold">Automation</h1>
      {sp.msg ? <p role="status" className="rounded bg-neutral-100 p-3 text-sm">{sp.msg}</p> : null}

      <LiveSummary initial={{ at: now.toISOString(), activity, health }} />

      {startup ? (
        <p data-testid="startup-recovery" className="rounded border p-3 text-sm">
          Worker started <When d={new Date(startup.at)} />: recovered {startup.recoveredJobs.length} job{startup.recoveredJobs.length === 1 ? "" : "s"}{startup.recoveredJobs.length ? ` (${startup.recoveredJobs.join(", ")})` : ""}
          {startup.resumedImports.length ? `; resumed import ${startup.resumedImports.map((i) => `${i.supplier} at ${i.at}`).join(", ")}` : "; no interrupted imports"}.
        </p>
      ) : null}

      <section className={`rounded-xl border p-4 text-sm ${controls.emergencyShutdown ? "border-red-400 bg-red-50" : ""}`}>
        <h2 className="font-bold">Kill switch</h2>
        <p className="my-2 text-neutral-700">{controls.emergencyShutdown ? "ALL JOBS ARE STOPPED (emergency shutdown). Only the read-only watchdog still runs." : "Automation is running. The kill switch stops every job, checkout and supplier orders at once."}</p>
        <form action={killSwitchAction}>
          <input type="hidden" name="on" value={controls.emergencyShutdown ? "0" : "1"} />
          <button className="min-h-11 rounded border px-3 font-medium">{controls.emergencyShutdown ? "Resume automation" : "Stop everything now"}</button>
        </form>
      </section>

      <section>
        <h2 className="mb-2 font-bold">Orders waiting for your approval ({held.length})</h2>
        {held.length === 0 ? <p className="text-sm text-neutral-600">None. Orders are held here when they hit one of your limits below.</p> : (
          <ul className="space-y-2 text-sm">
            {held.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 rounded border p-2">
                <span><b>{o.number}</b> · {money(o.totalCents)} · <When d={o.createdAt} /><br /><span className="text-neutral-700">{holdBy.get(o.id)?.detail ?? "held by a limit"}</span></span>
                <form action={approveOrderAction}><input type="hidden" name="orderId" value={o.id} /><button className="min-h-11 rounded border px-3">Approve</button></form>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section id="alerts">
        <h2 className="mb-2 font-bold">Open alerts ({alerts.length + opsAlerts.length})</h2>
        {alerts.length + opsAlerts.length === 0 ? <p className="text-sm text-neutral-600">None.</p> : (
          <ul className="space-y-2 text-sm">
            {opsAlerts.map((a) => (
              <li key={a.id} className="rounded border p-2"><Badge tone={SEVERITY[a.severity].tone}>{SEVERITY[a.severity].label}</Badge> <b>{a.title}</b><br />{a.detail}{a.href ? <> <a className="underline" href={a.href}>Open</a></> : null}</li>
            ))}
            {alerts.map((a) => (
              <li key={a.id} className="flex flex-wrap items-start justify-between gap-2 rounded border p-2">
                <span className="min-w-0"><Badge tone={(SEVERITY[a.severity] ?? SEVERITY.warning).tone}>{(SEVERITY[a.severity] ?? SEVERITY.warning).label}</Badge> <b>{a.subject}</b> · {a.occurrences > 1 ? `${a.occurrences} times, ` : ""}last <When d={a.lastSeenAt} /><br />{a.message}</span>
                <form action={ackAlertAction}><input type="hidden" name="id" value={a.id} /><button className="min-h-11 px-2 underline">Acknowledge</button></form>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs text-neutral-600">Application errors and backups: <a className="underline" href="/admin/alerts">Alerts page</a>.</p>
      </section>

      <section>
        <h2 className="mb-2 font-bold">Jobs</h2>
        <div className="overflow-x-auto" data-testid="jobs-scroll">
          <table className="w-full min-w-[720px] text-xs">
            <thead className="text-left text-neutral-600"><tr><th className="py-1">Job</th><th>Status</th><th>Last run</th><th>Next run</th><th>Last error</th><th>Actions</th></tr></thead>
            <tbody>
              {states.map((s) => (
                <tr key={s.job} className="border-t align-top" data-job={s.job}>
                  <td className="py-2 font-medium">{s.job}</td>
                  <td>{jobStatus(s)}</td>
                  <td><When d={s.lastRunAt} /></td>
                  <td>{s.paused ? "Paused" : s.deadLetteredAt ? "Stopped" : s.nextRunAt ? <When d={s.nextRunAt} /> : "As soon as a worker or cron runs"}</td>
                  <td className="max-w-xs break-words">{s.lastError ?? ""}</td>
                  <td className="space-x-2 whitespace-nowrap">
                    <form action={runJobNowAction} className="inline"><input type="hidden" name="job" value={s.job} /><button className="min-h-11 underline">Run now</button></form>
                    <form action={pauseJobAction} className="inline"><input type="hidden" name="job" value={s.job} /><input type="hidden" name="paused" value={s.paused ? "0" : "1"} /><button className="min-h-11 underline">{s.paused ? "Resume" : "Pause"}</button></form>
                    {s.deadLetteredAt ? <form action={retryDeadJobAction} className="inline"><input type="hidden" name="job" value={s.job} /><button className="min-h-11 underline">Retry</button></form> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h2 className="mb-2 font-bold">Suppliers</h2>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-xs">
            <thead className="text-left text-neutral-600"><tr><th className="py-1">Supplier</th><th>Reliability</th><th>Signals (30 days)</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              {suppliers.map((s) => {
                const r = s.reliability;
                const sj = supplierJobs.filter((j) => j.supplier === s.code);
                return (
                  <tr key={s.id} className="border-t align-top" data-supplier={s.code}>
                    <td className="py-2 font-medium">{s.name}</td>
                    <td>{r?.scorePct == null ? <span className="text-neutral-500">Not enough data yet</span> : <Badge tone={r.scorePct < settings.supplierSuspendBelowScore ? "red" : r.scorePct < 80 ? "amber" : "green"}>{r.scorePct}/100</Badge>}</td>
                    <td>{r ? `${r.ordersCount} orders, ${r.failureCount} failed, ${r.lateShipments} late, ${r.outOfStockAfterSale} out of stock; ${r.apiErrors}/${r.apiCalls} API errors (48 h)` : ""}</td>
                    <td className="space-y-1">
                      {r?.suspendedAt ? <><Badge tone="red">Suspended</Badge><br /><span>{r.suspendedReason}</span><br /><When d={r.suspendedAt} /></> : <Badge tone="green">Active</Badge>}
                      {r?.overrideAt ? <><br /><Badge tone="amber">Kept active by you</Badge></> : null}
                      {sj.map((j) => <div key={j.job}>{j.deadLetteredAt ? <Badge tone="red">{j.job}: stopped</Badge> : <Badge tone="amber">{j.job}: {j.consecutiveFailures} failure(s)</Badge>}</div>)}
                    </td>
                    <td className="space-y-1">
                      {r?.suspendedAt ? <form action={liftSuspensionAction}><input type="hidden" name="supplierId" value={s.id} /><input type="hidden" name="note" value="lifted from the Automation page" /><button className="min-h-11 underline">Lift suspension</button></form> : null}
                      {r?.overrideAt && !r.suspendedAt ? <form action={clearOverrideAction}><input type="hidden" name="supplierId" value={s.id} /><button className="min-h-11 underline">Clear override</button></form> : null}
                      {sj.filter((j) => j.deadLetteredAt).map((j) => <form key={j.job} action={retrySupplierJobAction}><input type="hidden" name="job" value={j.job} /><input type="hidden" name="supplier" value={s.code} /><button className="min-h-11 underline">Retry {j.job}</button></form>)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="mt-1 text-xs text-neutral-600">Suppliers scoring under {settings.supplierSuspendBelowScore}/100 (with at least {settings.supplierMinSample} orders) are suspended automatically: no imports and no new orders. They are never re-activated automatically.</p>
      </section>

      <section>
        <h2 className="mb-2 font-bold">Import progress</h2>
        {etas.length === 0 ? <p className="text-sm text-neutral-600">No import has run yet.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[600px] text-xs" data-testid="eta-table">
              <thead className="text-left text-neutral-600"><tr><th className="py-1">Supplier</th><th>Status</th><th>Progress</th><th>Speed</th><th>Time left</th></tr></thead>
              <tbody>
                {etas.map((e) => (
                  <tr key={e.supplier} className="border-t align-top">
                    <td className="py-2 font-medium">{e.supplier}</td>
                    <td>{e.status === "importing" ? <Badge tone="blue">Importing{e.resumePage ? ` (next page ${e.resumePage})` : ""}</Badge> : e.status === "complete" ? <Badge tone="green">Complete</Badge> : <Badge tone="grey">Not started</Badge>}</td>
                    <td>{e.status === "complete" ? <>Last full pass <When d={e.lastPassCompletedAt ? new Date(e.lastPassCompletedAt) : null} /></> : `${e.scannedThisPass.toLocaleString()} of ${e.total == null ? "unknown" : e.total.toLocaleString()}${e.percent == null ? "" : ` (${e.percent}%)`}`}</td>
                    <td>{e.ratePerMin == null ? "unknown" : `${e.ratePerMin} products/min`}</td>
                    <td>{e.status === "complete" ? "" : e.etaMinutes == null ? "unknown" : e.etaMinutes < 90 ? `about ${e.etaMinutes} min` : `about ${Math.round(e.etaMinutes / 60)} h`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        <h2 className="mb-2 font-bold">Costs</h2>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[600px] text-xs" data-testid="costs-table">
            <thead className="text-left text-neutral-600"><tr><th className="py-1">Period</th><th>Operating expenses</th><th>Supplier spend: actual / estimated</th><th>Card fees: actual / estimated</th><th>Average per day</th></tr></thead>
            <tbody>
              {costs.map((c) => (
                <tr key={c.label} className="border-t"><td className="py-2 font-medium">{c.label}</td><td>{money(c.operatingCents)}</td><td>{money(c.supplierActualCents)} / {money(c.supplierEstimatedCents)}</td><td>{money(c.feesActualCents)} / {money(c.feesEstimatedCents)}</td><td>{money(c.dailyCostCents)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-1 text-xs text-neutral-600">Actual = charged by suppliers / fees recorded from Stripe. Estimated = the cost worked out when each order was paid. Expenses come from the Finance page.</p>
      </section>

      <section>
        <h2 className="mb-2 font-bold">Products hidden by automation ({hidden.length})</h2>
        {hidden.length === 0 ? <p className="text-sm text-neutral-600">None.</p> : (
          <ul className="space-y-2 text-sm">
            {hidden.map((h) => (
              <li key={h.productId} className="flex flex-wrap items-center justify-between gap-2 rounded border p-2">
                <span className="min-w-0"><b>{hiddenTitles.get(h.productId) ?? h.productId}</b> · hidden <When d={h.hiddenAt} /><br /><span className="text-neutral-700">{h.reason}</span></span>
                <form action={reenableProductAction}><input type="hidden" name="productId" value={h.productId} /><button className="min-h-11 rounded border px-3">Re-enable</button></form>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="mb-2 font-bold">Limits</h2>
        <form action={saveLimitsAction} className="space-y-3 rounded-xl border p-4 text-sm" data-testid="limits-form">
          <div className="grid gap-3 sm:grid-cols-2">
            <label>Max supplier spend per day ($)<input name="maxSupplierSpendPerDay" type="number" step="0.01" min="0" defaultValue={(settings.maxSupplierSpendPerDayCents / 100).toFixed(2)} className="mt-1 w-full rounded border px-2 py-2" /></label>
            <label>Max supplier spend per order ($)<input name="maxSpendPerOrder" type="number" step="0.01" min="0" defaultValue={(settings.maxSpendPerOrderCents / 100).toFixed(2)} className="mt-1 w-full rounded border px-2 py-2" /></label>
            <label>Max orders sent to suppliers per hour<input name="maxOrdersPerHour" type="number" step="1" min="0" defaultValue={settings.maxOrdersPerHour} className="mt-1 w-full rounded border px-2 py-2" /></label>
            <label>Max price change per reprice run (%)<input name="maxPriceChangePct" type="number" step="0.1" min="0" defaultValue={settings.maxPriceChangePct} className="mt-1 w-full rounded border px-2 py-2" /></label>
            <label>Max new products imported per day<input name="maxNewProductsPerDay" type="number" step="1" min="0" defaultValue={settings.maxNewProductsPerDay} className="mt-1 w-full rounded border px-2 py-2" /></label>
            <label>Suspend suppliers scoring under (0-100)<input name="supplierSuspendBelowScore" type="number" step="1" min="0" max="100" defaultValue={settings.supplierSuspendBelowScore} className="mt-1 w-full rounded border px-2 py-2" /></label>
            <label>Orders needed before a supplier can be suspended<input name="supplierMinSample" type="number" step="1" min="1" defaultValue={settings.supplierMinSample} className="mt-1 w-full rounded border px-2 py-2" /></label>
            <label>Shipment counts as late after (days)<input name="lateShipmentDays" type="number" step="1" min="1" max="60" defaultValue={settings.lateShipmentDays} className="mt-1 w-full rounded border px-2 py-2" /></label>
          </div>
          <fieldset className="flex flex-wrap gap-x-4 gap-y-1">
            <legend className="mb-1 font-semibold">Jobs switched on</legend>
            {JOB_NAMES.map((j) => {
              const st = states.find((s) => s.job === j);
              const on = st ? !st.paused : jobsOn[j] ?? true;
              return <label key={j} className="flex min-h-11 items-center gap-2"><input type="checkbox" name={`job_${j}`} defaultChecked={on} /> {j}</label>;
            })}
          </fieldset>
          <p className="text-xs text-neutral-600">An order over a limit is held for your approval and nothing is sent. The hard caps and authorisation in Settings still apply; the stricter one wins. Every change is logged.</p>
          <button className="btn-primary min-h-11">Save limits</button>
        </form>
      </section>

      <section>
        <h2 className="mb-2 font-bold">Recent runs</h2>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-xs" data-testid="runs-table">
            <thead className="text-left text-neutral-600"><tr><th className="py-1">Job</th><th>Result</th><th>Started</th><th>Attempt</th><th>Started by</th><th>Took</th><th>Error</th></tr></thead>
            <tbody>
              {runs.map((r) => {
                const st = RUN_STATUS[r.status] ?? { tone: "grey" as const, label: r.status };
                return (
                  <tr key={r.id} className="border-t align-top" data-run={r.job}><td className="py-1">{r.job}</td><td><Badge tone={st.tone}>{st.label}</Badge></td><td><When d={r.startedAt} /></td><td>{r.attempt}</td><td>{r.trigger}</td><td>{r.durationMs != null ? `${(r.durationMs / 1000).toFixed(1)} s` : ""}</td><td className="max-w-xs break-words">{r.error ?? ""}</td></tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
