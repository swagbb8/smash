import type { PnlMonth } from "./pnl";

const NUMERIC = /^-?\d+(\.\d+)?$/;

/**
 * One CSV field (RFC 4180). Fields holding a comma, a double quote or a line break are quoted, and
 * embedded quotes are doubled. Text that a spreadsheet would read as a formula (leading = + - @ or
 * a tab) gets a leading apostrophe. Plain numbers, including negatives, are left alone.
 */
export function csvCell(value: string | number): string {
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  let s = value;
  if (/^[=+\-@\t\r]/.test(s) && !NUMERIC.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: (string | number)[][]): string {
  return rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

const dollars = (cents: number) => (cents / 100).toFixed(2);

export const PNL_CSV_HEADER = [
  "month", "booked_orders", "revenue", "refunds", "supplier_product_cost", "shipping_paid",
  "payment_fees", "payment_fees_estimated", "gross_margin", "expenses", "net_profit",
  "awaiting_supplier_cost_orders", "awaiting_supplier_cost_revenue",
];

export function pnlToCsv(rows: PnlMonth[]): string {
  const body = rows.map((r) => [
    r.month,
    r.bookedOrders,
    dollars(r.revenueCents),
    dollars(r.refundsCents),
    dollars(r.productCostCents),
    dollars(r.shippingPaidCents),
    dollars(r.paymentFeesCents),
    dollars(r.paymentFeesEstimatedCents),
    dollars(r.grossMarginCents),
    dollars(r.expensesCents),
    dollars(r.netProfitCents),
    r.awaitingSupplierCostOrders,
    dollars(r.awaitingSupplierCostRevenueCents),
  ]);
  return toCsv([PNL_CSV_HEADER, ...body]);
}
