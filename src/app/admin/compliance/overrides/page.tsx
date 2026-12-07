import Link from "next/link";
import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { NEVER_SELL_RULES } from "@/lib/compliance/never-sell";
import { revokeOverrideAction } from "../actions";

export default async function OverridesPage({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  await requireAdmin();
  const sp = await searchParams;
  const overrides = await db.complianceOverride.findMany({ orderBy: { createdAt: "desc" }, take: 200, include: { product: { select: { title: true, slug: true } } } });
  return (
    <div className="space-y-5">
      <p className="text-sm"><Link className="underline" href="/admin/compliance">← Compliance</Link></p>
      <h1 className="text-2xl font-bold">Never-sell rules and overrides</h1>
      {sp.msg ? <p className="rounded bg-neutral-100 p-3 text-sm">{sp.msg}</p> : null}
      <table className="w-full text-sm"><thead className="text-left text-neutral-500"><tr><th>Rule</th><th>What it catches</th><th>Severity</th></tr></thead>
        <tbody>{NEVER_SELL_RULES.map((r) => <tr key={r.id} className="border-t"><td className="py-1 font-mono text-xs">{r.id}</td><td>{r.label}</td><td>{r.severity === "HARD" ? "Hard block: cannot be overridden" : "Review: owner may override with a reason"}</td></tr>)}</tbody></table>
      <h2 className="text-lg font-bold">Override audit trail</h2>
      {overrides.length === 0 ? <p className="text-sm text-neutral-500">No overrides recorded.</p> : (
        <table className="w-full text-sm"><thead className="text-left text-neutral-500"><tr><th>When</th><th>Product</th><th>Rule</th><th>Reason</th><th>By</th><th>State</th></tr></thead>
          <tbody>{overrides.map((o) => (
            <tr key={o.id} className="border-t align-top"><td className="py-1">{o.createdAt.toLocaleString("en-US")}</td><td><Link className="underline" href={`/product/${o.product.slug}`}>{o.product.title}</Link></td><td>{o.ruleId}</td><td className="max-w-xs">{o.reason}</td><td>{o.actor}</td>
              <td>{o.revokedAt ? `revoked ${o.revokedAt.toLocaleDateString("en-US")}` : <form action={revokeOverrideAction}><input type="hidden" name="overrideId" value={o.id} /><button className="underline">Revoke</button></form>}</td></tr>
          ))}</tbody></table>
      )}
    </div>
  );
}
