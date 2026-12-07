import Link from "next/link";
import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { unmappedQueue } from "@/lib/catalog/category-mapping";
import { mapCategoryAction } from "../actions";

export default async function CategoryMappingPage({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  await requireAdmin();
  const sp = await searchParams;
  const [queue, mapped, categories] = await Promise.all([
    unmappedQueue(db),
    db.categoryMapping.findMany({ where: { OR: [{ categoryId: { not: null } }, { ignored: true }] }, orderBy: { lastSeenAt: "desc" }, take: 100, include: { category: true } }),
    db.category.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true, parentId: true } }),
  ]);
  return (
    <div className="space-y-5">
      <p className="text-sm"><Link className="underline" href="/admin/compliance">← Compliance</Link></p>
      <h1 className="text-2xl font-bold">Supplier category mapping</h1>
      <p className="text-sm text-neutral-700">Every supplier category string must map to one of our departments. Products whose category is unmapped are held and cannot be sold. Mapping a category re-checks the products already imported under it.</p>
      {sp.msg ? <p className="rounded bg-neutral-100 p-3 text-sm">{sp.msg}</p> : null}
      <h2 className="text-lg font-bold">Unmapped queue ({queue.length})</h2>
      {queue.length === 0 ? <p className="text-sm text-neutral-500">Nothing waiting.</p> : (
        <table className="w-full text-sm">
          <thead className="text-left text-neutral-500"><tr><th>Supplier</th><th>Their category</th><th>Seen</th><th>Example</th><th>Map to</th></tr></thead>
          <tbody>{queue.map((r) => (
            <tr key={r.id} className="border-t align-top">
              <td className="py-2">{r.supplierCode}</td><td>{r.sourceLabel}</td><td>{r.seenCount}</td><td className="max-w-xs truncate">{r.sampleTitle}</td>
              <td>
                <form action={mapCategoryAction} className="flex gap-2">
                  <input type="hidden" name="mappingId" value={r.id} />
                  <select name="categoryId" required defaultValue="" className="rounded border px-2 py-1"><option value="" disabled>Choose department</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.parentId ? "  - " : ""}{c.name}</option>)}</select>
                  <button className="rounded border px-3 py-1">Map</button>
                </form>
                <form action={mapCategoryAction} className="mt-1"><input type="hidden" name="mappingId" value={r.id} /><input type="hidden" name="ignore" value="1" /><button className="text-xs underline">Never import this category</button></form>
              </td>
            </tr>
          ))}</tbody>
        </table>
      )}
      <h2 className="text-lg font-bold">Mapped</h2>
      <table className="w-full text-sm">
        <thead className="text-left text-neutral-500"><tr><th>Supplier</th><th>Their category</th><th>Department</th><th>By</th></tr></thead>
        <tbody>{mapped.map((r) => (
          <tr key={r.id} className="border-t"><td className="py-1">{r.supplierCode}</td><td>{r.sourceLabel}</td><td>{r.ignored ? "(ignored)" : r.category?.name}</td><td>{r.mappedBy ?? ""}</td></tr>
        ))}</tbody>
      </table>
    </div>
  );
}
