import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { getControls } from "@/lib/runtime";
import { JOB_NAMES } from "@/lib/automation/cycle";
import { ensureJobState } from "@/lib/automation/jobs";
import { ackAlertAction, killSwitchAction, pauseJobAction, retryDeadJobAction, runJobNowAction } from "./actions";

export const dynamic = "force-dynamic";
const fmt = (d: Date | null | undefined) => (d ? d.toISOString().replace("T", " ").slice(0, 19) + "Z" : "never");

export default async function AutomationPage() {
  await requireAdmin();
  for (const j of JOB_NAMES) await ensureJobState(db, j);
  const [controls, states, runs, alerts] = await Promise.all([
    getControls(),
    db.jobState.findMany({ where: { job: { in: JOB_NAMES } }, orderBy: { job: "asc" } }),
    db.jobRun.findMany({ orderBy: { startedAt: "desc" }, take: 25 }),
    db.automationAlert.findMany({ where: { resolvedAt: null }, orderBy: { lastSeenAt: "desc" }, take: 50 }),
  ]);
  const now = new Date();
  const status = (s: (typeof states)[number]) =>
    s.deadLetteredAt ? "DEAD-LETTERED" : s.leaseExpiresAt && s.leaseExpiresAt > now ? "RUNNING" : s.paused ? "PAUSED" : s.consecutiveFailures > 0 ? `RETRYING (${s.consecutiveFailures})` : "OK";
  return (
    <div className="space-y-8">
      <h1 className="text-2xl font-bold">Automation</h1>

      <section className={`rounded-xl border p-4 text-sm ${controls.emergencyShutdown ? "border-red-400 bg-red-50" : ""}`}>
        <h2 className="font-bold">Kill switch</h2>
        <p className="my-2 text-xs text-neutral-600">{controls.emergencyShutdown ? "ALL JOBS ARE STOPPED (emergency shutdown). Only the read-only watchdog still runs." : "Automation is running. The kill switch stops every job, checkout and supplier orders at once."}</p>
        <form action={killSwitchAction}>
          <input type="hidden" name="on" value={controls.emergencyShutdown ? "0" : "1"} />
          <button className="rounded border px-3 py-1 font-medium">{controls.emergencyShutdown ? "Resume automation" : "Stop everything now"}</button>
        </form>
      </section>

      <section>
        <h2 className="mb-2 font-bold">Open alerts ({alerts.length})</h2>
        {alerts.length === 0 ? <p className="text-sm text-neutral-500">None.</p> : (
          <ul className="space-y-2 text-sm">
            {alerts.map((a) => (
              <li key={a.id} className="flex items-start justify-between gap-3 rounded border p-2">
                <span><b>{a.kind}</b> · {a.subject} · seen {a.occurrences}× · last {fmt(a.lastSeenAt)}<br />{a.message}</span>
                <form action={ackAlertAction}><input type="hidden" name="id" value={a.id} /><button className="underline">Acknowledge</button></form>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="mb-2 font-bold">Jobs</h2>
        <table className="w-full text-xs">
          <thead className="text-left text-neutral-500"><tr><th>Job</th><th>Status</th><th>Last run</th><th>Next run</th><th>Failures</th><th>Last error</th><th>Actions</th></tr></thead>
          <tbody>
            {states.map((s) => (
              <tr key={s.job} className="border-t align-top">
                <td className="py-2 font-medium">{s.job}</td>
                <td>{status(s)}</td>
                <td>{fmt(s.lastRunAt)}<br /><span className="text-neutral-500">ok {fmt(s.lastSuccessAt)}</span></td>
                <td>{s.paused ? "paused" : s.deadLetteredAt ? "stopped" : fmt(s.nextRunAt)}</td>
                <td>{s.consecutiveFailures}</td>
                <td className="max-w-xs break-words">{s.lastError ?? ""}</td>
                <td className="space-x-2 whitespace-nowrap">
                  <form action={runJobNowAction} className="inline"><input type="hidden" name="job" value={s.job} /><button className="underline">Run now</button></form>
                  <form action={pauseJobAction} className="inline"><input type="hidden" name="job" value={s.job} /><input type="hidden" name="paused" value={s.paused ? "0" : "1"} /><button className="underline">{s.paused ? "Resume" : "Pause"}</button></form>
                  {s.deadLetteredAt ? <form action={retryDeadJobAction} className="inline"><input type="hidden" name="job" value={s.job} /><button className="underline">Retry dead job</button></form> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section>
        <h2 className="mb-2 font-bold">Recent runs</h2>
        <table className="w-full text-xs">
          <thead className="text-left text-neutral-500"><tr><th>Job</th><th>Status</th><th>Started</th><th>Attempt</th><th>Trigger</th><th>Duration</th><th>Error</th></tr></thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id} className="border-t align-top"><td className="py-1">{r.job}</td><td>{r.status}</td><td>{fmt(r.startedAt)}</td><td>{r.attempt}</td><td>{r.trigger}</td><td>{r.durationMs != null ? `${(r.durationMs / 1000).toFixed(1)}s` : ""}</td><td className="max-w-xs break-words">{r.error ?? ""}</td></tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
