import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { registeredSupplierCodes, buildSupplier } from "@/lib/supplier/registry";
import { runSupplierAction, loadMockCatalogAction } from "../actions";
import { SUPPLIER_MATRIX } from "@/lib/supplier/matrix";


export default async function AdminSuppliers({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  await requireAdmin();
  const sp = await searchParams;
  const rows = await db.supplier.findMany({ include: { _count: { select: { listings: true } } } });
  const status = (code: string) => {
    try {
      return buildSupplier(code) ? "credentials present" : "not configured";
    } catch {
      return "error";
    }
  };
  return (
    <div className="space-y-8">
      <h1 className="text-2xl font-bold">Suppliers</h1>
      {sp.msg ? <p className="rounded bg-neutral-100 p-3 text-sm">{sp.msg}</p> : null}

      <section>
        <h2 className="mb-2 font-bold">Integrations</h2>
        <table className="w-full text-sm">
          <thead className="text-left text-neutral-500"><tr><th>Code</th><th>Kind</th><th>Configuration</th><th>Listings</th><th>Actions</th></tr></thead>
          <tbody>
            {registeredSupplierCodes().map((code) => {
              const row = rows.find((r) => r.code === code);
              const isMock = code === "mock";
              return (
                <tr key={code} className="border-t align-top">
                  <td className="py-2 font-medium">{code}</td>
                  <td>{isMock ? "MOCK (sandbox data)" : "Live API adapter"}</td>
                  <td>{status(code)}</td>
                  <td>{row?._count.listings ?? 0}</td>
                  <td className="space-x-3">
                    {(["import", "sync", "tracking"] as const).map((op) => (
                      <form key={op} action={runSupplierAction} className="inline">
                        <input type="hidden" name="code" value={code} />
                        <input type="hidden" name="op" value={op} />
                        <button className="underline">{op}</button>
                      </form>
                    ))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section>
        <h2 className="mb-2 font-bold">Load sandbox catalogue (mock data)</h2>
        <form action={loadMockCatalogAction} className="flex gap-2 text-sm">
          <input name="count" type="number" min={10} max={5000} defaultValue={200} className="w-28 rounded border px-2 py-1" />
          <button className="rounded border px-3">Generate and import mock products</button>
        </form>
      </section>

      <section>
        <h2 className="mb-2 font-bold">Supplier evaluation matrix</h2>
        <p className="mb-2 text-xs text-neutral-500">Status reflects verified research. Items marked unverified must be confirmed against the supplier&apos;s current documentation before use.</p>
        <table className="w-full text-xs">
          <thead className="text-left text-neutral-500"><tr><th>Supplier</th><th>API</th><th>Neutral packaging</th><th>Integration</th><th>Notes</th></tr></thead>
          <tbody>
            {SUPPLIER_MATRIX.map((s) => (
              <tr key={s.name} className="border-t align-top"><td className="py-1">{s.name}</td><td>{s.api}</td><td>{s.neutral}</td><td>{s.integration}</td><td>{s.notes}</td></tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
