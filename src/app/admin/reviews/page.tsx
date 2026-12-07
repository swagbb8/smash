import Link from "next/link";
import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { setReviewVisibilityAction } from "./actions";

const PAGE_SIZE = 50;
const FILTERS = [["all", "All"], ["shown", "Shown"], ["hidden", "Hidden"]] as const;

export default async function AdminReviews({ searchParams }: { searchParams: Promise<{ status?: string; page?: string; msg?: string }> }) {
  await requireAdmin();
  const sp = await searchParams;
  const status = sp.status === "hidden" || sp.status === "shown" ? sp.status : "all";
  const page = Math.max(1, Number(sp.page ?? 1) || 1);
  const where = status === "hidden" ? { published: false } : status === "shown" ? { published: true } : {};
  const [items, total, hiddenCount] = await Promise.all([
    db.review.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      include: { product: { select: { title: true, slug: true } } },
    }),
    db.review.count({ where }),
    db.review.count({ where: { published: false } }),
  ]);
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Reviews <span className="text-base font-normal text-neutral-500">({total.toLocaleString()} {status === "all" ? "total" : status}; {hiddenCount} hidden)</span></h1>
      {sp.msg ? <p className="rounded bg-neutral-100 p-3 text-sm">{sp.msg}</p> : null}
      <nav className="flex gap-3 text-sm">
        {FILTERS.map(([key, label]) => (
          <Link key={key} href={`/admin/reviews?status=${key}`} className={`rounded border px-3 py-1 ${status === key ? "font-semibold" : ""}`}>{label}</Link>
        ))}
      </nav>
      <table className="w-full text-sm">
        <thead className="text-left text-neutral-500"><tr><th>Product</th><th>Review</th><th>Author</th><th>Date</th><th>Status</th><th></th></tr></thead>
        <tbody>
          {items.map((r) => (
            <tr key={r.id} className="border-t align-top">
              <td className="py-2"><Link className="underline" href={`/product/${r.product.slug}`}>{r.product.title}</Link></td>
              <td className="max-w-md pr-4">
                <p className="font-semibold">★ {r.rating} {r.title}</p>
                <p className="text-neutral-700">{r.body}</p>
              </td>
              <td>{r.authorName}</td>
              <td>{r.createdAt.toLocaleDateString("en-US")}</td>
              <td>{r.published ? "Shown" : "Hidden"}</td>
              <td>
                <form action={setReviewVisibilityAction}>
                  <input type="hidden" name="reviewId" value={r.id} />
                  <input type="hidden" name="published" value={r.published ? "false" : "true"} />
                  <button className="underline">{r.published ? "Hide" : "Show"}</button>
                </form>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {items.length === 0 ? <p className="text-sm text-neutral-500">No reviews match this filter.</p> : null}
      <div className="flex gap-4 text-sm">
        {page > 1 ? <Link href={`?status=${status}&page=${page - 1}`}>← Prev</Link> : null}
        {page * PAGE_SIZE < total ? <Link href={`?status=${status}&page=${page + 1}`}>Next →</Link> : null}
      </div>
    </div>
  );
}
