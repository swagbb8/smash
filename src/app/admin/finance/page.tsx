import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { money } from "@/lib/format";
import { supplierReliability } from "@/lib/automation/reports";
import { loadOrderEconomics, summarizeEconomics } from "@/lib/finance/profit";
import { buildMonthlyPnl, expensesCountedIn, loadMonthlyPnl, monthKey } from "@/lib/finance/pnl";
import { EXPENSE_CATEGORIES, listExpenses } from "@/lib/finance/expenses";
import { addExpenseAction, deleteExpenseAction } from "./actions";


const RANGES = ["7", "30", "all"] as const;
const dollarsOrDash = (cents: number | null) => (cents === null ? "n/a" : money(cents));

export default async function AdminFinance({ searchParams }: { searchParams: Promise<{ range?: string; month?: string; msg?: string }> }) {
  await requireAdmin();
  const sp = await searchParams;
  const range = (RANGES as readonly string[]).includes(sp.range ?? "") ? sp.range! : "30";
  const since = range === "all" ? undefined : new Date(Date.now() - Number(range) * 86400e3);
  const now = new Date();

  const [econ, pnl, expenses, rel] = await Promise.all([
    loadOrderEconomics(db, since),
    loadMonthlyPnl(db, now),
    listExpenses(db),
    supplierReliability(db),
  ]);
  const s = summarizeEconomics(econ);
  const latest = pnl.length > 0 ? pnl[pnl.length - 1].month : monthKey(now);
  const month = /^\d{4}-\d{2}$/.test(sp.month ?? "") ? sp.month! : latest;
  const monthRow = pnl.find((r) => r.month === month) ?? buildMonthlyPnl({ orders: [], refunds: [], expenses: [], through: month }).find((r) => r.month === month)!;
  const counted = expensesCountedIn(expenses, month);
  const monthlyPnlDisplay = [...pnl].reverse();

  return (
    <div className="space-y-10">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h1 className="text-2xl font-bold">Finance</h1>
        <nav className="flex gap-3 text-sm">
          <span className="text-neutral-500">Per-order range:</span>
          {RANGES.map((r) => <a key={r} href={`?range=${r}`} className={`underline ${r === range ? "font-bold" : ""}`}>{r === "all" ? "All time" : `${r} days`}</a>)}
          <a href="/admin/finance/export.csv" className="underline">Download monthly P&amp;L (CSV)</a>
        </nav>
      </div>
      {sp.msg ? <p className="rounded bg-neutral-100 p-3 text-sm">{sp.msg}</p> : null}

      <section className="grid gap-8 md:grid-cols-2">
        <div>
          <h2 className="mb-1 font-bold">Actual profit (booked)</h2>
          <p className="mb-2 text-xs text-neutral-500">Only orders whose supplier cost is booked. Uses real supplier cost, refunds, and Stripe fees where Stripe has supplied them.</p>
          <table className="w-full max-w-md text-sm">
            <tbody>
              <tr className="border-t"><td className="py-2">Orders counted</td><td className="text-right">{s.actual.orders}</td></tr>
              <tr className="border-t"><td className="py-2">Revenue</td><td className="text-right">{money(s.actual.revenueCents)}</td></tr>
              <tr className="border-t"><td className="py-2">Refunds</td><td className="text-right">{money(-s.actual.refundedCents)}</td></tr>
              <tr className="border-t"><td className="py-2">Supplier product cost</td><td className="text-right">{money(-s.actual.productCostCents)}</td></tr>
              <tr className="border-t"><td className="py-2">Shipping paid to suppliers</td><td className="text-right">{money(-s.actual.shippingPaidCents)}</td></tr>
              <tr className="border-t"><td className="py-2">Payment fees</td><td className="text-right">{money(-s.actual.paymentFeeCents)}</td></tr>
              <tr className="border-t"><td className="py-2">Supplier claims recovered</td><td className="text-right">{money(s.actual.recoveredCents)}</td></tr>
              <tr className="border-t"><td className="py-2 pl-4 text-neutral-500">of which estimated (no Stripe fee yet)</td><td className="text-right text-neutral-500">{money(s.actual.paymentFeeEstimatedCents)}</td></tr>
              <tr className="border-t-2 font-bold"><td className="py-2">Actual profit</td><td className="text-right">{money(s.actual.profitCents)}</td></tr>
              <tr className="border-t"><td className="py-2">Loss-making orders</td><td className="text-right">{s.actual.lossOrders}</td></tr>
              <tr className="border-t"><td className="py-2">Awaiting supplier cost (excluded)</td><td className="text-right">{s.awaitingSupplierCost.orders} orders, {money(s.awaitingSupplierCost.revenueCents)}</td></tr>
            </tbody>
          </table>
        </div>

        <div>
          <h2 className="mb-1 font-bold">Estimated profit (fixed at time of sale)</h2>
          <p className="mb-2 text-xs text-neutral-500">Recorded when each order was paid, from the supplier cost and policy in force then. It is never recalculated. Overhead and advertising are not in per-order profit; they are in the expense ledger.</p>
          <table className="w-full max-w-md text-sm">
            <tbody>
              <tr className="border-t"><td className="py-2">Orders with a recorded estimate</td><td className="text-right">{s.estimated.orders}</td></tr>
              <tr className="border-t"><td className="py-2">Revenue</td><td className="text-right">{money(s.estimated.revenueCents)}</td></tr>
              <tr className="border-t"><td className="py-2">Supplier product cost (estimated)</td><td className="text-right">{money(-s.estimated.productCostCents)}</td></tr>
              <tr className="border-t"><td className="py-2">Shipping (estimated)</td><td className="text-right">{money(-s.estimated.shippingCents)}</td></tr>
              <tr className="border-t"><td className="py-2">Payment fees (estimated)</td><td className="text-right">{money(-s.estimated.paymentFeeCents)}</td></tr>
              <tr className="border-t"><td className="py-2">Refund allowance (estimated)</td><td className="text-right">{money(-s.estimated.refundAllowanceCents)}</td></tr>
              <tr className="border-t-2 font-bold"><td className="py-2">Estimated profit</td><td className="text-right">{money(s.estimated.profitCents)}</td></tr>
              <tr className="border-t"><td className="py-2">Orders with no recorded estimate</td><td className="text-right">{s.missingEstimate}</td></tr>
              <tr className="border-t"><td className="py-2 text-neutral-500">Difference, actual minus estimate (orders with both; not added to either)</td><td className="text-right text-neutral-500">{money(s.sameOrderDifferenceCents)}</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h2 className="mb-1 font-bold">Per-order profit</h2>
        <p className="mb-2 text-xs text-neutral-500">Actual and estimated are separate columns. Showing the most recent 50 orders in the range.</p>
        <table className="w-full text-sm">
          <thead className="text-left text-neutral-500"><tr><th>Order</th><th>Placed</th><th>Status</th><th className="text-right">Estimated at sale</th><th className="text-right">Actual</th></tr></thead>
          <tbody>
            {econ.slice(0, 50).map((r) => (
              <tr key={r.orderId} className="border-t align-top">
                <td className="py-1">{r.number}</td>
                <td>{r.createdAt.toLocaleDateString("en-US", { timeZone: "UTC" })}</td>
                <td>{r.status.replaceAll("_", " ").toLowerCase()}</td>
                <td className="text-right">{dollarsOrDash(r.estimate?.profitCents ?? null)}</td>
                <td className="text-right">{r.actual.booked ? money(r.actual.profitCents ?? 0) : "awaiting supplier cost"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {econ.length === 0 ? <p className="text-sm text-neutral-500">No paid orders in this range.</p> : null}
      </section>

      <section>
        <h2 className="mb-1 font-bold">Monthly P&amp;L</h2>
        <p className="mb-2 text-xs text-neutral-500">UTC months. Only orders with booked supplier cost enter revenue and costs. Refunds count in the month they were issued. Net profit = gross margin − refunds − expenses. Payment fees use Stripe&apos;s figure where supplied, otherwise the policy estimate.</p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="text-left text-neutral-500">
              <tr><th>Month</th><th className="text-right">Orders</th><th className="text-right">Revenue</th><th className="text-right">Refunds</th><th className="text-right">Supplier cost</th><th className="text-right">Shipping</th><th className="text-right">Payment fees</th><th className="text-right">Gross margin</th><th className="text-right">Expenses</th><th className="text-right">Net profit</th><th className="text-right">Awaiting cost</th></tr>
            </thead>
            <tbody>
              {monthlyPnlDisplay.map((r) => (
                <tr key={r.month} className="border-t">
                  <td className="py-1"><a href={`?month=${r.month}&range=${range}`} className="underline">{r.month}</a></td>
                  <td className="text-right">{r.bookedOrders}</td>
                  <td className="text-right">{money(r.revenueCents)}</td>
                  <td className="text-right">{money(-r.refundsCents)}</td>
                  <td className="text-right">{money(-r.productCostCents)}</td>
                  <td className="text-right">{money(-r.shippingPaidCents)}</td>
                  <td className="text-right">{money(-r.paymentFeesCents)}{r.paymentFeesEstimatedCents > 0 ? <span className="text-neutral-500"> ({money(r.paymentFeesEstimatedCents)} est.)</span> : null}</td>
                  <td className="text-right">{money(r.grossMarginCents)}</td>
                  <td className="text-right">{money(-r.expensesCents)}</td>
                  <td className="text-right font-semibold">{money(r.netProfitCents)}</td>
                  <td className="text-right text-neutral-500">{r.awaitingSupplierCostOrders > 0 ? `${r.awaitingSupplierCostOrders} (${money(r.awaitingSupplierCostRevenueCents)})` : "0"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {pnl.length === 0 ? <p className="text-sm text-neutral-500">No activity yet.</p> : null}
      </section>

      <section className="space-y-3 rounded-xl border p-5 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-bold">Chosen month: {month}</h2>
          <form method="get" className="flex items-center gap-2">
            <input type="hidden" name="range" value={range} />
            <input type="month" name="month" defaultValue={month} className="rounded border px-2 py-1" />
            <button className="rounded border px-3 py-1">Show</button>
          </form>
        </div>
        <table className="w-full max-w-md">
          <tbody>
            <tr className="border-t"><td className="py-2">Gross margin</td><td className="text-right">{money(monthRow.grossMarginCents)}</td></tr>
            <tr className="border-t"><td className="py-2">Refunds issued</td><td className="text-right">{money(-monthRow.refundsCents)}</td></tr>
            <tr className="border-t"><td className="py-2">Expenses</td><td className="text-right">{money(-monthRow.expensesCents)}</td></tr>
            <tr className="border-t-2 font-bold"><td className="py-2">Net profit</td><td className="text-right">{money(monthRow.netProfitCents)}</td></tr>
          </tbody>
        </table>
        <p className="text-xs text-neutral-500">Expenses counted: {counted.length}. Recurring expenses count in every month from their own month onward.</p>
      </section>

      <section className="space-y-4">
        <h2 className="font-bold">Business expenses</h2>
        <form action={addExpenseAction} className="grid gap-2 text-sm md:grid-cols-7">
          <select name="category" required className="rounded border px-2 py-1" defaultValue="OTHER">
            {EXPENSE_CATEGORIES.map((c) => <option key={c} value={c}>{c.toLowerCase()}</option>)}
          </select>
          <input name="amount" required inputMode="decimal" placeholder="Amount $" className="rounded border px-2 py-1" />
          <input name="date" type="date" required className="rounded border px-2 py-1" />
          <input name="note" maxLength={200} placeholder="Note" className="rounded border px-2 py-1 md:col-span-2" />
          <label className="flex items-center gap-2"><input type="checkbox" name="recurring" /> Monthly</label>
          <button className="btn-primary">Add expense</button>
        </form>
        <table className="w-full text-sm">
          <thead className="text-left text-neutral-500"><tr><th>Date</th><th>Category</th><th>Note</th><th>Recurring</th><th className="text-right">Amount</th><th /></tr></thead>
          <tbody>
            {expenses.map((e) => (
              <tr key={e.id} className="border-t">
                <td className="py-1">{e.date.toLocaleDateString("en-US", { timeZone: "UTC" })}</td>
                <td>{e.category.toLowerCase()}</td>
                <td>{e.note}</td>
                <td>{e.recurring ? "monthly" : "one-off"}</td>
                <td className="text-right">{money(e.amountCents)}</td>
                <td className="text-right">
                  <form action={deleteExpenseAction}>
                    <input type="hidden" name="id" value={e.id} />
                    <button className="text-neutral-500 underline">Delete</button>
                  </form>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {expenses.length === 0 ? <p className="text-sm text-neutral-500">No expenses recorded.</p> : null}
      </section>

      <section>
        <h2 className="mb-2 font-bold">Unprofitable orders (actual)</h2>
        {s.actual.lossOrders === 0 ? <p className="text-sm text-neutral-500">None in this range.</p> : (
          <ul className="text-sm">
            {econ.filter((r) => r.actual.booked && (r.actual.profitCents ?? 0) < 0).slice(0, 50).map((r) => (
              <li key={r.orderId}>{r.number} · actual {money(r.actual.profitCents ?? 0)}</li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="mb-2 font-bold">Supplier reliability</h2>
        <ul className="text-sm">{rel.map((x) => <li key={x.id}>{x.name}: score {(x.reliability?.score ?? 0.5).toFixed(2)}, orders {x._count.orders}</li>)}</ul>
      </section>
    </div>
  );
}
