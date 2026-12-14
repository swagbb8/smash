import Link from "next/link";
import { db } from "@/lib/db";
import { money, shortOptionLabel } from "@/lib/format";
import { currentCustomer } from "@/lib/accounts/session";
import { listSubscriptions } from "@/lib/subscriptions/service";
import { readVisitorId } from "@/lib/visitor";
import { sellableProductWhere } from "@/lib/storefront/visibility";
import { signUpAction, signInAction, signOutAction, changeSubscriptionAction, resendVerificationAction } from "./actions";

const STATUS_LABEL: Record<string, string> = { ACTIVE: "Active", PAUSED: "Paused", CANCELLED: "Cancelled" };

function SubscriptionButton({ subscriptionId, next, label, danger }: { subscriptionId: string; next: "ACTIVE" | "PAUSED" | "CANCELLED"; label: string; danger?: boolean }) {
  return (
    <form action={changeSubscriptionAction}>
      <input type="hidden" name="subscriptionId" value={subscriptionId} />
      <input type="hidden" name="next" value={next} />
      <button className={`rounded border px-3 py-1 text-sm ${danger ? "border-red-300 text-red-700" : ""}`}>{label}</button>
    </form>
  );
}

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ error?: string; subError?: string; subscribed?: string; notice?: string }> }) {
  const sp = await searchParams;
  const customer = await currentCustomer(db);
  if (!customer) {
    return (
      <div className="mx-auto grid max-w-3xl gap-8 md:grid-cols-2">
        {sp.error ? <p className="col-span-full rounded bg-red-50 p-3 text-sm text-red-700">{sp.error}</p> : null}
        {sp.notice ? <p role="status" className="col-span-full rounded bg-green-50 p-3 text-sm text-green-800">{sp.notice}</p> : null}
        <form action={signInAction} className="space-y-3 rounded-xl border p-6">
          <h1 className="text-xl font-bold">Sign in</h1>
          <input name="email" type="email" required autoComplete="email" placeholder="Email" className="w-full rounded border px-3 py-2" />
          <input name="password" type="password" required autoComplete="current-password" placeholder="Password" className="w-full rounded border px-3 py-2" />
          <button className="btn-primary w-full">Sign in</button>
          <p className="text-sm"><Link href="/account/forgot" className="underline">Forgot your password?</Link></p>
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
  const [orders, subscriptions, visitorId] = await Promise.all([
    db.order.findMany({
      where: { customerId: customer.id, status: { not: "PENDING_PAYMENT" } },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: { id: true, number: true, status: true, totalCents: true, createdAt: true },
    }),
    listSubscriptions(db, customer.id),
    readVisitorId(),
  ]);
  const savedCount = visitorId
    ? await db.wishlistItem.count({ where: { visitorId, product: sellableProductWhere() } })
    : 0;
  return (
    <div className="space-y-8">
      {sp.notice ? <p role="status" className="rounded bg-green-50 p-3 text-sm text-green-800">{sp.notice}</p> : null}
      {!customer.emailVerified ? (
        <form action={resendVerificationAction} className="flex flex-wrap items-center gap-3 rounded bg-amber-50 p-3 text-sm text-amber-900">
          <span>Your email address is not confirmed yet.</span><button className="underline">Send me a confirmation link</button>
        </form>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Hello{customer.name ? `, ${customer.name}` : ""}</h1>
          <p className="text-sm text-neutral-500">{customer.email}</p>
          <p className="mt-1 text-sm"><Link className="underline" href="/wishlist">{savedCount} saved {savedCount === 1 ? "item" : "items"} on your wishlist</Link></p>
        </div>
        <form action={signOutAction}><button className="text-sm underline">Sign out</button></form>
      </div>
      <section className="space-y-3">
        <h2 className="font-semibold">Subscriptions</h2>
        <p className="text-xs text-neutral-500">Renewals are not charged yet. Live subscription billing needs the store owner&apos;s approval.</p>
        {sp.subscribed ? <p className="rounded bg-green-50 p-3 text-sm text-green-800">Subscription saved.</p> : null}
        {sp.subError ? <p className="rounded bg-red-50 p-3 text-sm text-red-700">{sp.subError}</p> : null}
        {subscriptions.length === 0 ? <p className="text-sm text-neutral-500">No subscriptions yet. You can subscribe from any product page.</p> : (
          <ul className="space-y-3">
            {subscriptions.map((s) => (
              <li key={s.id} className="flex flex-wrap items-start justify-between gap-3 rounded-xl border p-4 text-sm">
                <div className="space-y-1">
                  <p className="font-semibold">{s.variant.product.title} <span className="font-normal text-neutral-500">({shortOptionLabel(s.variant.product.title, s.variant.optionLabel)})</span></p>
                  <p className="text-neutral-600">Every {s.interval} days · {money(s.priceCents)} per cycle · {STATUS_LABEL[s.status] ?? s.status}</p>
                  {s.status === "ACTIVE" ? <p className="text-xs text-neutral-500">Next cycle: {s.nextRunAt.toLocaleDateString("en-US")}</p> : null}
                </div>
                <div className="flex flex-wrap gap-2">
                  {s.status === "ACTIVE" ? <SubscriptionButton subscriptionId={s.id} next="PAUSED" label="Pause" /> : null}
                  {s.status === "PAUSED" ? <SubscriptionButton subscriptionId={s.id} next="ACTIVE" label="Resume" /> : null}
                  {s.status !== "CANCELLED" ? <SubscriptionButton subscriptionId={s.id} next="CANCELLED" label="Cancel subscription" danger /> : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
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
