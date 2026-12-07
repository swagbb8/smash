import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { money } from "@/lib/format";
import { toggleProductAction } from "../actions";


export default async function AdminProducts({ searchParams }: { searchParams: Promise<{ q?: string; status?: string; page?: string }> }) {
  await requireAdmin();
  const sp = await searchParams;
  const page = Math.max(1, Number(sp.page ?? 1));
  const where = {
    ...(sp.q ? { title: { contains: sp.q, mode: "insensitive" as const } } : {}),
    ...(sp.status === "published" ? { published: true } : sp.status === "unpublished" ? { published: false } : {}),
  };
  const [items, total] = await Promise.all([
    db.product.findMany({
      where,
      orderBy: { updatedAt: "desc" },
      skip: (page - 1) * 50,
      take: 50,
      include: { variants: { take: 1, orderBy: { priceCents: "asc" } }, listings: { include: { supplier: true }, take: 3 } },
    }),
    db.product.count({ where }),
  ]);
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Products <span className="text-base font-normal text-neutral-500">({total.toLocaleString()})</span></h1>
      <form className="flex flex-wrap gap-2 text-sm">
        <input name="q" defaultValue={sp.q} placeholder="Search title" className="rounded border px-3 py-1" />
        <select name="status" defaultValue={sp.status} className="rounded border px-2 py-1">
          <option value="">All</option><option value="published">Published</option><option value="unpublished">Unpublished</option>
        </select>
        <button className="rounded border px-3">Filter</button>
      </form>
      <div className="overflow-x-auto"><table className="w-full text-sm">
        <thead className="text-left text-neutral-500"><tr><th>Product</th><th>Price</th><th>Suppliers</th><th>Status</th><th></th></tr></thead>
        <tbody>
          {items.map((p) => (
            <tr key={p.id} className="border-t align-top">
              <td className="py-2">{p.title}</td>
              <td>{p.variants[0] ? money(p.variants[0].priceCents) : "—"}</td>
              <td>{p.listings.map((l) => `${l.supplier.code}:${l.status.toLowerCase()}`).join(", ")}</td>
              <td>{p.published ? "Published" : "Unpublished"}</td>
              <td>
                <form action={toggleProductAction}>
                  <input type="hidden" name="productId" value={p.id} />
                  <button className="underline">{p.published ? "Unpublish" : "Publish"}</button>
                </form>
              </td>
            </tr>
          ))}
        </tbody>
      </table></div>
      <div className="flex gap-4 text-sm">
        {page > 1 ? <a href={`?page=${page - 1}`}>← Prev</a> : null}
        {page * 50 < total ? <a href={`?page=${page + 1}`}>Next →</a> : null}
      </div>
    </div>
  );
}
