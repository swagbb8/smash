import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { money } from "@/lib/format";
import { listCoupons } from "@/lib/promotions/admin";
import { createCouponAction, toggleCouponAction } from "./actions";

function discountLabel(type: string, value: number): string {
  return type === "PERCENT" ? `${value}% off` : `${money(value)} off`;
}

function statusOf(c: { active: boolean; expiresAt: Date | null; maxRedemptions: number | null; redemptions: number }, now: Date): string {
  if (!c.active) return "Disabled";
  if (c.expiresAt && c.expiresAt < now) return "Expired";
  if (c.maxRedemptions !== null && c.redemptions >= c.maxRedemptions) return "Used up";
  return "Active";
}

export default async function AdminCoupons({ searchParams }: { searchParams: Promise<{ msg?: string; error?: string }> }) {
  await requireAdmin();
  const sp = await searchParams;
  const now = new Date();
  const coupons = await listCoupons(db);
  return (
    <div className="space-y-8">
      <h1 className="text-2xl font-bold">Coupons</h1>
      {sp.msg ? <p className="rounded bg-neutral-100 p-3 text-sm">{sp.msg}</p> : null}
      {sp.error ? <p className="rounded bg-red-50 p-3 text-sm text-red-700">{sp.error}</p> : null}

      <form action={createCouponAction} className="grid gap-3 rounded-xl border p-5 text-sm md:grid-cols-6">
        <h2 className="font-bold md:col-span-6">New coupon</h2>
        <label className="md:col-span-2">Code
          <input name="code" required minLength={3} maxLength={32} placeholder="SPRING10" className="mt-1 w-full rounded border px-2 py-1 uppercase" />
        </label>
        <label>Type
          <select name="type" defaultValue="PERCENT" className="mt-1 w-full rounded border px-2 py-1">
            <option value="PERCENT">Percentage</option>
            <option value="FIXED">Fixed amount ($)</option>
          </select>
        </label>
        <label>Value
          <input name="value" required inputMode="decimal" placeholder="10" className="mt-1 w-full rounded border px-2 py-1" />
        </label>
        <label>Expires (optional)
          <input name="expiresOn" type="date" className="mt-1 w-full rounded border px-2 py-1" />
        </label>
        <label>Minimum spend $ (optional)
          <input name="minSpend" inputMode="decimal" placeholder="0" className="mt-1 w-full rounded border px-2 py-1" />
        </label>
        <div className="md:col-span-6">
          <button className="btn-primary">Create coupon</button>
          <p className="mt-2 text-xs text-neutral-500">Codes are stored in capitals. Letters, numbers, underscores and hyphens only.</p>
        </div>
      </form>

      <table className="w-full text-sm">
        <thead className="text-left text-neutral-500"><tr><th>Code</th><th>Discount</th><th>Minimum</th><th>Expires</th><th>Used</th><th>Status</th><th></th></tr></thead>
        <tbody>
          {coupons.map((c) => (
            <tr key={c.id} className="border-t">
              <td className="py-2 font-mono">{c.code}</td>
              <td>{discountLabel(c.type, c.value)}</td>
              <td>{c.minSubtotalCents ? money(c.minSubtotalCents) : "—"}</td>
              <td>{c.expiresAt ? c.expiresAt.toLocaleDateString("en-US") : "Never"}</td>
              <td>{c.redemptions}{c.maxRedemptions !== null ? ` / ${c.maxRedemptions}` : ""}</td>
              <td>{statusOf(c, now)}</td>
              <td>
                <form action={toggleCouponAction}>
                  <input type="hidden" name="couponId" value={c.id} />
                  <input type="hidden" name="active" value={c.active ? "false" : "true"} />
                  <button className="underline">{c.active ? "Disable" : "Enable"}</button>
                </form>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {coupons.length === 0 ? <p className="text-sm text-neutral-500">No coupons yet.</p> : null}
    </div>
  );
}
