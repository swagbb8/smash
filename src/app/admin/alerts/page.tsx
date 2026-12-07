import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { collectAlerts } from "@/lib/ops/alerts";
import { resolveErrorAction } from "./actions";

const COLOUR = { critical: "border-red-300 bg-red-50", warning: "border-amber-300 bg-amber-50", info: "border-neutral-200 bg-neutral-50" } as const;
const LABEL = { critical: "Act now", warning: "Look soon", info: "FYI" } as const;

export default async function Alerts() {
  await requireAdmin();
  const [alerts, errors, backups] = await Promise.all([
    collectAlerts(db),
    db.errorEvent.findMany({ orderBy: { lastSeenAt: "desc" }, take: 30 }),
    db.backupRun.findMany({ orderBy: { finishedAt: "desc" }, take: 5 }),
  ]);
  const critical = alerts.filter((a) => a.severity === "critical").length;
  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Alerts</h1>
        <p data-testid="alert-summary" className="text-sm text-neutral-600">{critical > 0 ? `${critical} need action now.` : alerts.length > 0 ? "Nothing urgent." : "All clear."} Computed from stored facts each time you open this page.</p>
      </div>

      <section className="space-y-2" aria-label="Current alerts">
        {alerts.length === 0 ? <p className="rounded border p-3 text-sm">No alerts.</p> : alerts.map((a) => (
          <div key={a.id} className={`rounded border p-3 text-sm ${COLOUR[a.severity]}`}>
            <p className="font-semibold"><span className="mr-2 rounded bg-white px-2 py-0.5 text-xs">{LABEL[a.severity]}</span>{a.title}</p>
            <p className="mt-1 text-neutral-700">{a.detail}</p>
            {a.href ? <a className="mt-1 inline-block underline" href={a.href}>Open</a> : null}
          </div>
        ))}
      </section>

      <section className="space-y-2 rounded-xl border p-4 text-sm">
        <h2 className="font-bold">Recent errors</h2>
        {errors.length === 0 ? <p className="text-neutral-600">No errors captured.</p> : (
          <ul className="space-y-2">
            {errors.map((e) => (
              <li key={e.id} className="flex flex-wrap items-start justify-between gap-2 border-b pb-2">
                <div className="min-w-0">
                  <p className="font-mono text-xs break-all">{e.source} · {e.name}: {e.message}</p>
                  <p className="text-xs text-neutral-500">{e.count}x · last {e.lastSeenAt.toISOString()} {e.resolvedAt ? "· resolved" : ""}</p>
                </div>
                {e.resolvedAt ? null : <form action={resolveErrorAction}><input type="hidden" name="id" value={e.id} /><button className="min-h-11 rounded border px-3">Mark resolved</button></form>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-2 rounded-xl border p-4 text-sm">
        <h2 className="font-bold">Backups</h2>
        {backups.length === 0 ? <p className="text-neutral-600">No backup or restore test has been recorded.</p> : (
          <ul>{backups.map((b) => <li key={b.id}>{b.ok ? "OK" : "FAILED"} · {b.kind} · {b.finishedAt.toISOString()}{b.bytes ? ` · ${(Number(b.bytes) / 1048576).toFixed(1)} MB` : ""}</li>)}</ul>
        )}
      </section>
    </div>
  );
}
