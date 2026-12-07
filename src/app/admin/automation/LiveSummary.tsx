"use client";

import { useEffect, useState } from "react";
import type { Activity, Health } from "@/lib/automation/dashboard";

const TZ = "America/Chicago";
const money = (c: number) => `$${(c / 100).toFixed(2)}`;
const local = (iso: string | null) => (iso ? new Intl.DateTimeFormat("en-US", { timeZone: TZ, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso)) : "");
function ago(iso: string | null, now: number) {
  if (!iso) return "never";
  const s = Math.round((now - new Date(iso).getTime()) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export interface LiveData { at: string; activity: Activity; health: Health }

function Tile({ label, value, tone = "" , testid }: { label: string; value: string; tone?: string; testid?: string }) {
  return (
    <div data-testid={testid} className={`rounded-lg border p-3 ${tone}`}>
      <p className="text-xs text-neutral-600">{label}</p>
      <p className="text-lg font-bold">{value}</p>
    </div>
  );
}

/** Activity and health tiles, refreshed every 15 s from /admin/automation/status. */
export default function LiveSummary({ initial }: { initial: LiveData }) {
  const [data, setData] = useState(initial);
  const [now, setNow] = useState(() => new Date(initial.at).getTime());
  const [stale, setStale] = useState(false);
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const r = await fetch("/admin/automation/status", { cache: "no-store" });
        if (!r.ok) throw new Error(String(r.status));
        const j = (await r.json()) as LiveData;
        if (alive) { setData(j); setNow(new Date(j.at).getTime()); setStale(false); }
      } catch {
        if (alive) setStale(true);
      }
    };
    const t = setInterval(tick, 15_000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  const { activity: a, health: h } = data;
  const workerTone = h.workerAgeMs === null ? "bg-neutral-50" : h.workerAgeMs > 10 * 60_000 ? "bg-red-50 border-red-300" : "bg-green-50 border-green-300";
  return (
    <section data-testid="live-summary" aria-label="Live activity and health" className="space-y-3">
      <p className="text-xs text-neutral-600">Updates every 15 seconds · last update {local(data.at)}{stale ? " · could not refresh, showing the last data" : ""}</p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <Tile testid="tile-orders" label="Orders today" value={String(a.ordersToday)} />
        <Tile label="Revenue today" value={money(a.revenueTodayCents)} />
        <Tile label="Paid, not yet sent to supplier" value={String(a.paidUnfulfilled)} tone={a.paidUnfulfilled ? "bg-amber-50" : ""} />
        <Tile label="Waiting for your approval" value={String(a.awaitingApproval)} tone={a.awaitingApproval ? "bg-amber-50" : ""} />
        <Tile label="Jobs running now" value={a.jobsRunning.length ? a.jobsRunning.join(", ") : "none"} />
        <Tile label="Database response" value={h.dbRoundTripMs === null ? "DOWN" : `${h.dbRoundTripMs} ms`} tone={h.dbRoundTripMs === null ? "bg-red-50" : ""} />
        <Tile testid="tile-worker" label="Worker last seen" value={h.workerBeatAt ? ago(h.workerBeatAt, now) : "No worker running"} tone={workerTone} />
        <Tile label="Last cron trigger" value={h.lastCronAt ? ago(h.lastCronAt, now) : "Never"} />
        <Tile label="Needs attention" value={String(h.alertsBySeverity.needs_attention)} tone={h.alertsBySeverity.needs_attention ? "bg-red-50 border-red-300" : ""} />
        <Tile label="Warnings" value={String(h.alertsBySeverity.warning)} tone={h.alertsBySeverity.warning ? "bg-amber-50" : ""} />
        <Tile label="Info" value={String(h.alertsBySeverity.info)} />
        <Tile label="Unresolved app errors" value={String(h.openErrors)} tone={h.openErrors ? "bg-amber-50" : ""} />
      </div>
      <details className="rounded border text-sm">
        <summary className="flex min-h-11 cursor-pointer items-center px-3 font-semibold">Latest business events ({a.events.length})</summary>
        <ul className="divide-y">
          {a.events.length === 0 ? <li className="p-3 text-neutral-600">Nothing yet.</li> : a.events.map((e, i) => (
            <li key={i} className="flex flex-wrap gap-x-3 p-2"><span className="w-28 shrink-0 text-neutral-600" title={local(e.at)}>{ago(e.at, now)}</span><span className="min-w-0 break-words">{e.text}</span></li>
          ))}
        </ul>
      </details>
    </section>
  );
}
