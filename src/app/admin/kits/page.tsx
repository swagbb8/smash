import Link from "next/link";
import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { MIN_FILLED } from "@/lib/kits/templates";
import { rebuildKitsAction, toggleKitHiddenAction } from "./actions";

export default async function AdminKits({ searchParams }: { searchParams: Promise<{ msg?: string; error?: string }> }) {
  await requireAdmin();
  const sp = await searchParams;
  const kits = await db.kit.findMany({
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    include: { items: { orderBy: { position: "asc" }, include: { product: { select: { title: true, slug: true } } } } },
  });
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Kits</h1>
      <p className="max-w-2xl text-sm text-neutral-700">
        Kits are filled automatically from in-stock products every six hours. A kit shows in the store once at least {MIN_FILLED} of its
        slots are filled. Items keep their normal prices. Hide any kit you don&apos;t want shown; it stays hidden after rebuilds.
      </p>
      {sp.msg ? <p role="status" className="rounded bg-neutral-100 p-3 text-sm">{sp.msg}</p> : null}
      {sp.error ? <p role="alert" className="rounded bg-red-50 p-3 text-sm text-red-900">{sp.error}</p> : null}
      <form action={rebuildKitsAction}><button className="btn-primary">Rebuild kits now</button></form>
      <ul className="space-y-4">
        {kits.map((k) => {
          const status = k.hiddenByOwner ? "Hidden by you" : k.published ? "In the store" : `Not enough items (${k.items.length} of ${MIN_FILLED} needed)`;
          return (
            <li key={k.id} className="rounded border border-neutral-200 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-semibold">{k.title}</p>
                  <p className="text-sm text-neutral-700">{status}{k.builtAt ? `, filled ${k.builtAt.toLocaleString("en-US")}` : ""}</p>
                </div>
                <div className="flex gap-2">
                  {k.published && !k.hiddenByOwner ? <Link href={`/kits/${k.slug}`} className="inline-flex min-h-11 items-center px-3 text-sm underline">View</Link> : null}
                  <form action={toggleKitHiddenAction}>
                    <input type="hidden" name="id" value={k.id} />
                    <button className="min-h-11 rounded border border-neutral-300 px-4 text-sm font-semibold">{k.hiddenByOwner ? "Show" : "Hide"}</button>
                  </form>
                </div>
              </div>
              {k.items.length > 0 ? (
                <ul className="mt-3 list-disc pl-5 text-sm text-neutral-700">
                  {k.items.map((i) => <li key={i.id}><span className="font-medium">{i.role}:</span> {i.product.title}</li>)}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
      {kits.length === 0 ? <p className="text-sm text-neutral-700">No kits yet. Tap Rebuild kits now to fill them from the catalogue.</p> : null}
    </div>
  );
}
