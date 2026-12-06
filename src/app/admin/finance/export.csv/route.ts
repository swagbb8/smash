import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { pnlToCsv } from "@/lib/finance/csv";
import { loadMonthlyPnl } from "@/lib/finance/pnl";

/** Monthly P&L as CSV. The admin session is checked before any figures are read. */
export async function GET() {
  await requireAdmin();
  const rows = await loadMonthlyPnl(db, new Date());
  return new Response(pnlToCsv(rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="smash-monthly-pnl.csv"',
      "Cache-Control": "no-store",
    },
  });
}
