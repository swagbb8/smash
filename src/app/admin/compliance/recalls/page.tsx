import Link from "next/link";
import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { resolveMatchAction, runRecallsAction } from "../actions";

export default async function RecallsPage({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  await requireAdmin();
  const sp = await searchParams;
  const [open, recent, lastRun, noticeCount] = await Promise.all([
    db.recallMatch.findMany({ where: { status: { in: ["QUARANTINED", "POSSIBLE", "CONFIRMED"] } }, orderBy: { createdAt: "desc" }, take: 100, include: { notice: true, product: { select: { title: true, slug: true, complianceStatus: true } } } }),
    db.recallNotice.findMany({ orderBy: { recalledAt: "desc" }, take: 15 }),
    db.auditLog.findFirst({ where: { action: "recalls.run" }, orderBy: { createdAt: "desc" } }),
    db.recallNotice.count(),
  ]);
  return (
    <div className="space-y-5">
      <p className="text-sm"><Link className="underline" href="/admin/compliance">← Compliance</Link></p>
      <h1 className="text-2xl font-bold">Recall monitoring</h1>
      <p className="text-sm text-neutral-700">Feeds: openFDA food, drug and device enforcement reports, and CPSC recalls. Matches on UPC, or brand plus product name, are quarantined automatically. A brand-only match is flagged but not quarantined. The worker runs this every 6 hours.</p>
      {sp.msg ? <p className="rounded bg-neutral-100 p-3 text-sm">{sp.msg}</p> : null}
      <form action={runRecallsAction}><button className="btn-primary px-4 py-2">Run recall check now</button> <span className="text-sm text-neutral-500">Last run: {lastRun ? lastRun.createdAt.toLocaleString("en-US") : "never"} · {noticeCount} notices stored</span></form>
      <h2 className="text-lg font-bold">Matches needing a decision ({open.length})</h2>
      {open.length === 0 ? <p className="text-sm text-neutral-500">No open matches.</p> : (
        <ul className="space-y-3">{open.map((m) => (
          <li key={m.id} className="rounded border p-3 text-sm">
            <p><span className="mr-2 rounded bg-red-100 px-2 py-0.5 text-xs font-semibold">{m.status}</span><Link className="font-semibold underline" href={`/product/${m.product.slug}`}>{m.product.title}</Link> <span className="text-neutral-500">{m.confidence} · matched on {m.matchedOn.join(" + ")}</span></p>
            <p className="mt-1 text-neutral-800">{m.notice.source} {m.notice.externalId}: {m.notice.title.slice(0, 160)}{m.notice.reason ? ` Reason: ${m.notice.reason.slice(0, 160)}` : ""}{m.notice.url ? <> <a className="underline" href={m.notice.url} rel="noreferrer noopener" target="_blank">source</a></> : null}</p>
            {m.status === "CONFIRMED" ? <p className="mt-1 text-neutral-600">Confirmed: {m.note}</p> : (
              <form action={resolveMatchAction} className="mt-2 flex flex-wrap items-end gap-2">
                <input type="hidden" name="matchId" value={m.id} />
                <label className="text-xs">What did you check? (audited)<input name="note" required minLength={5} className="mt-1 block w-72 rounded border px-2 py-1 text-sm" /></label>
                <button name="decision" value="DISMISS" className="rounded border px-3 py-1">Not our product (release)</button>
                <button name="decision" value="CONFIRM" className="rounded border border-red-400 px-3 py-1">Confirmed recall (keep blocked)</button>
              </form>
            )}
          </li>
        ))}</ul>
      )}
      <h2 className="text-lg font-bold">Latest stored notices</h2>
      <table className="w-full text-sm"><thead className="text-left text-neutral-500"><tr><th>Source</th><th>ID</th><th>Firm</th><th>Product</th><th>Status</th></tr></thead>
        <tbody>{recent.map((n) => <tr key={n.id} className="border-t align-top"><td className="py-1">{n.source}</td><td>{n.externalId}</td><td>{n.firm}</td><td className="max-w-md truncate">{n.title}</td><td>{n.status ?? ""}</td></tr>)}</tbody></table>
    </div>
  );
}
