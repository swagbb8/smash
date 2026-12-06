import Link from "next/link";
import { db } from "@/lib/db";
import { money } from "@/lib/format";
import { currentCustomer } from "@/lib/accounts/session";
import { signUpAction, signInAction, signOutAction } from "./actions";

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const sp = await searchParams;
  const customer = await currentCustomer(db);
  if (!customer) {
    return (
      <div className="mx-auto grid max-w-3xl gap-8 md:grid-cols-2">
        {sp.error ? <p className="col-span-full rounded bg-red-50 p-3 text-sm text-red-700">{sp.error}</p> : null}
        <form action={signInAction} className="space-y-3 rounded-xl border p-6">
          <h1 className="text-xl font-bold">Sign in</h1>
          <input name="email" type="email" required autoComplete="email" placeholder="Email" className="w-full rounded border px-3 py-2" />
          <input name="password" type="password" required autoComplete="current-password" placeholder="Password" className="w-full rounded border px-3 py-2" />
          <button className="btn-primary w-full">Sign in</button>
        </form>
        <form action={signUpAction} className="space-y-3 rounded-xl border p-6">
          <h2 className="text-xl font-bold">Create account</h2>
          <input name="name" autoComplete="name" placeholder="Name (optional)" className="w-full rounded border px-3 py-2" />
          <input name="email" type="email" required autoComplete="email" placeholder="Email" className="w-full rounded border px-3 py-2" />
          <input name="password" type="password" required minLength={10} autoComplete="new-password" placeholder="Password (10+ characters)" className="w-full rounded border px-3 py-2" />
          <button className="btn-primary w-full">Create account</button>
          <p className="text-xs text-neutral-500">Your password is stored as a salted scrypt hash. We never store it in plain text.</p>
        </form>
      </div>
    );
  }
  const orders = await db.order.findMany({
    where: { customerId: customer.id, status: { not: "PENDING_PAYMENT" } },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: { id: true, number: true, status: true, totalCents: true, createdAt: true },
  });
  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Hello{customer.name ? `, ${customer.name}` : ""}</h1>
          <p className="text-sm text-neutral-500">{customer.email}</p>
        </div>
        <form action={signOutAction}><button className="text-sm underline">Sign out</button></form>
      </div>
      <section>
        <h2 className="mb-3 font-semibold">Your orders</h2>
        {orders.length === 0 ? <p className="text-neutral-500">No orders yet. <Link className="underline" href="/shop">Start shopping</Link>.</p> : (
          <table className="w-full text-sm">
            <thead className="text-left text-neutral-500"><tr><th>Order</th><th>Date</th><th>Status</th><th className="text-right">Total</th></tr></thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.id} className="border-t">
                  <td className="py-2"><Link className="underline" href={`/track?order=${o.number}`}>{o.number}</Link></td>
                  <td>{o.createdAt.toLocaleDateString("en-US")}</td>
                  <td>{o.status.replace(/_/g, " ").toLowerCase()}</td>
                  <td className="text-right">{money(o.totalCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
