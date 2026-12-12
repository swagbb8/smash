import type { Metadata } from "next";
import Link from "next/link";
import { db } from "@/lib/db";
import { filterNetwork, MATURITY, supplierNetwork } from "@/lib/supplier/network";
import { approveProductionAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Supplier network", robots: { index: false } };

const DEPTS = ["Many", "Electronics", "Home", "Clothing", "Pets", "Fitness", "Automotive", "Tools", "Toys", "Wall art", "Beauty", "Outdoor"];
const field = "h-11 rounded-xl border px-3 text-sm";
const tone = (m: string) => (m === "Production approved" ? "bg-emerald-600 text-white" : m === "Suspended" ? "bg-red-600 text-white" : MATURITY.indexOf(m as never) >= 4 ? "bg-emerald-100 text-emerald-900" : MATURITY.indexOf(m as never) >= 2 ? "bg-amber-100 text-amber-900" : "bg-neutral-100 text-neutral-700");

export default async function NetworkPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const all = await supplierNetwork(db);
  const list = filterNetwork(all, { q: sp.q, dept: sp.dept, price: sp.price, auto: sp.auto === "1", docs: sp.docs === "1", us: sp.us === "1", status: sp.status });
  const working = all.filter((e) => MATURITY.indexOf(e.maturity as never) >= MATURITY.indexOf("Authentication verified")).length;
  return (
    <div className="mx-auto max-w-2xl space-y-5 pb-10">
      <div>
        <h1 className="text-2xl font-extrabold">Supplier network</h1>
        <p className="mt-1 text-sm text-neutral-700">{all.length} suppliers tracked, {working} with a working connection, {all.reduce((n, e) => n + e.liveProducts, 0).toLocaleString("en-US")} live products from them. A supplier only moves up when there is proof: code, a passed test, live products, real orders.</p>
      </div>
      {sp.msg ? <p role="status" className="rounded-xl bg-neutral-100 p-3 text-sm font-semibold">{sp.msg}</p> : null}
      <form className="grid grid-cols-2 gap-2 text-sm" aria-label="Filter suppliers">
        <input name="q" defaultValue={sp.q} placeholder="Search" className={`${field} col-span-2`} />
        <select name="dept" defaultValue={sp.dept ?? ""} className={field}><option value="">All departments</option>{DEPTS.map((d) => <option key={d} value={d}>{d === "Many" ? "General merchandise" : d}</option>)}</select>
        <select name="price" defaultValue={sp.price ?? ""} className={field}><option value="">Free or paid</option><option value="free">Free</option><option value="paid">Paid</option><option value="unknown">Cost not verified</option></select>
        <select name="status" defaultValue={sp.status ?? ""} className={`${field} col-span-2`}><option value="">Any status</option><option value="working">Working connection or better</option>{MATURITY.map((m) => <option key={m} value={m}>{m}</option>)}<option value="Suspended">Suspended</option></select>
        <label className="flex items-center gap-2"><input type="checkbox" name="auto" value="1" defaultChecked={sp.auto === "1"} className="size-5" /> Bills automatically</label>
        <label className="flex items-center gap-2"><input type="checkbox" name="docs" value="1" defaultChecked={sp.docs === "1"} className="size-5" /> Public API docs</label>
        <label className="flex items-center gap-2"><input type="checkbox" name="us" value="1" defaultChecked={sp.us === "1"} className="size-5" /> US warehouse</label>
        <button className="min-h-11 rounded-full bg-neutral-900 px-4 font-extrabold text-white">Filter</button>
      </form>
      <ul className="space-y-3">
        {list.map((e) => (
          <li key={e.code} id={e.code} className="rounded-2xl border p-4">
            <div className="flex items-start justify-between gap-3">
              <p className="font-extrabold">{e.name}</p>
              <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-bold ${tone(e.maturity)}`}>{e.maturity}</span>
            </div>
            <p className="mt-1 text-sm text-neutral-700"><b>Next:</b> {e.next}</p>
            <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
              <div><dt className="text-neutral-500">Cost</dt><dd>{e.cost}</dd></div>
              <div><dt className="text-neutral-500">How it is paid</dt><dd>{e.billing}</dd></div>
              <div><dt className="text-neutral-500">Live products</dt><dd>{e.liveProducts.toLocaleString("en-US")}</dd></div>
              <div><dt className="text-neutral-500">US warehouse</dt><dd>{e.usWarehouse === null ? "Not verified" : e.usWarehouse ? "Yes" : "No"}</dd></div>
              <div className="col-span-2"><dt className="text-neutral-500">Departments</dt><dd>{e.departments.join(", ") || "Not verified"}</dd></div>
            </dl>
            <details className="mt-2 text-sm">
              <summary className="cursor-pointer font-semibold">Details and steps</summary>
              <p className="mt-2 text-neutral-700">{e.notes}</p>
              {e.ownerSteps.length ? <ol className="mt-2 list-decimal space-y-1 pl-5">{e.ownerSteps.map((s) => <li key={s}>{s}</li>)}</ol> : null}
              {e.accessRequest ? (
                <label className="mt-3 block font-semibold">Message to send them (tap, select all, copy)
                  <textarea readOnly rows={6} defaultValue={e.accessRequest} className="mt-1 block w-full rounded-xl border p-2 text-xs font-normal" />
                </label>
              ) : null}
              {e.maturity === "Payment verified" ? (
                <form action={approveProductionAction} className="mt-3 flex flex-wrap items-end gap-2">
                  <input type="hidden" name="code" value={e.code} />
                  <label className="font-semibold">Admin password<input name="password" type="password" autoComplete="current-password" className={`${field} mt-1 block`} /></label>
                  <button className="min-h-11 rounded-full bg-neutral-900 px-4 font-extrabold text-white">Approve for real orders</button>
                </form>
              ) : null}
            </details>
            <div className="mt-3 flex flex-wrap gap-2">
              {e.registrationUrl ? <a href={e.registrationUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center rounded-full bg-neutral-900 px-4 text-sm font-extrabold text-white">Open sign-up</a> : null}
              {e.docsUrl ? <a href={e.docsUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center rounded-full bg-neutral-100 px-4 text-sm font-extrabold">API docs</a> : null}
              {["Credentials required", "Adapter implemented", "Authentication verified", "Catalog verified"].includes(e.maturity) ? <Link href={`/admin/connections#${e.code}`} className="inline-flex min-h-11 items-center rounded-full bg-neutral-100 px-4 text-sm font-extrabold">Connect or test</Link> : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
