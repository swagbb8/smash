import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { money } from "@/lib/format";
import { CLAIM_TRANSITIONS, CLAIM_TYPES, claimTotals, type ClaimStatus } from "@/lib/returns/claims";
import { claimStepAction, openClaimAction } from "../returns/actions";

const input = "rounded border px-2 py-1";

export default async function ClaimsPage({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  await requireAdmin();
  const sp = await searchParams;
  const [claims, suppliers, totals] = await Promise.all([
    db.supplierClaim.findMany({ orderBy: { openedAt: "desc" }, take: 100, include: { supplier: { select: { code: true } }, order: { select: { number: true } } } }),
    db.supplier.findMany({ select: { id: true, code: true }, orderBy: { code: "asc" } }),
    claimTotals(db),
  ]);
  return (
    <div className="max-w-4xl space-y-6">
      <h1 className="text-2xl font-bold">Supplier claims</h1>
      {sp.msg ? <p className="rounded bg-neutral-100 p-3 text-sm">{sp.msg}</p> : null}
      <p className="text-sm text-neutral-600">Claims for damaged, lost or wrong items. Money a supplier pays back lowers that order&apos;s cost in the profit report and appears as a negative expense in the monthly P&amp;L.</p>
      <ul className="flex flex-wrap gap-4 text-sm">{totals.map((t) => <li key={t.status}>{t.status.toLowerCase()}: {t.count} · claimed {money(t.claimedCents)} · recovered {money(t.recoveredCents)}</li>)}</ul>
      <form action={openClaimAction} className="flex flex-wrap items-end gap-2 rounded-xl border p-4 text-sm">
        <label>Supplier<select name="supplierId" required className={`mt-1 block ${input}`}>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.code}</option>)}</select></label>
        <label>Order no.<input name="orderNumber" placeholder="SM-…" className={`mt-1 block w-44 ${input}`} /></label>
        <label>Type<select name="type" className={`mt-1 block ${input}`}>{CLAIM_TYPES.map((t) => <option key={t} value={t}>{t.toLowerCase().replace("_", " ")}</option>)}</select></label>
        <label>Amount ($)<input name="amount" type="number" step="0.01" min="0.01" required className={`mt-1 block w-24 ${input}`} /></label>
        <label>Supplier ref<input name="externalRef" maxLength={100} className={`mt-1 block w-32 ${input}`} /></label>
        <label>Note<input name="note" maxLength={500} className={`mt-1 block w-48 ${input}`} /></label>
        <button className="rounded border px-3 py-1">Open claim</button>
      </form>
      <ul className="space-y-2 text-sm">
        {claims.map((c) => (
          <li key={c.id} className="space-y-1 rounded border p-3">
            <p><b>{c.supplier.code}</b> · {c.type.toLowerCase().replace("_", " ")} · {c.status.toLowerCase()} · claimed {money(c.claimedCents)} · recovered {money(c.recoveredCents)}{c.order ? ` · order ${c.order.number}` : ""}{c.externalRef ? ` · ref ${c.externalRef}` : ""}</p>
            {c.note ? <p className="text-neutral-600">{c.note}</p> : null}
            <div className="flex flex-wrap gap-2">
              {(CLAIM_TRANSITIONS[c.status as ClaimStatus] ?? []).map((to) => (
                <form key={to} action={claimStepAction}><input type="hidden" name="id" value={c.id} /><input type="hidden" name="step" value={to} /><button className="rounded border px-2 py-1 text-xs">Mark {to.toLowerCase()}</button></form>
              ))}
              {c.status === "APPROVED" || c.status === "SUBMITTED" ? (
                <form action={claimStepAction} className="flex gap-1"><input type="hidden" name="id" value={c.id} /><input type="hidden" name="step" value="recover" /><input name="amount" type="number" step="0.01" min="0.01" placeholder="Received $" className={`w-28 ${input}`} required /><input name="reference" placeholder="Payment ref" className={`w-32 ${input}`} /><button className="rounded border px-2 py-1 text-xs">Record money received</button></form>
              ) : null}
            </div>
          </li>
        ))}
        {claims.length === 0 ? <li className="text-neutral-500">No claims.</li> : null}
      </ul>
    </div>
  );
}
