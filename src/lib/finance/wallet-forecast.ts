import type { PrismaClient } from "@prisma/client";
import { getAutomationSettings } from "../automation/limits";
import { raiseAlert } from "../automation/alerts";
import { CJ_WALLET_URL } from "../automation/supplier-payments";

/**
 * Supplier wallet forecast from real supplier spending. Integer cents throughout. No forecast is shown until there is
 * at least a week of history and five paid supplier orders; before that the dashboard says so instead of guessing.
 * The "current volume" rate is the highest of the 7, 14 and 30 day averages (the conservative choice).
 */
const DAY = 86_400_000;
export const CRITICAL_DAYS = 5;

export type Scenario = { label: string; perDayCents: number; days: number | null };
export type Funding = {
  code: string; walletCents: number | null; checkedAt: Date | null; owedCents: number; unknownCents: number; reservationsCents: number;
  reserveCents: number; usableCents: number | null; avg: { d7: number; d14: number; d30: number }; forecast: boolean; forecastNote: string;
  scenarios: Scenario[]; targetCents: number; topUpToTargetCents: number | null; topUpUrl: string;
};

export async function supplierFunding(db: PrismaClient, code = "cj", now = new Date()): Promise<Funding | null> {
  const s = await db.supplier.findUnique({ where: { code } });
  if (!s) return null;
  const settings = await getAutomationSettings(db);
  const sum = async (where: object) => (await db.supplierOrder.aggregate({ where: { supplierId: s.id, ...where }, _sum: { costCents: true } }))._sum.costCents ?? 0;
  const [owedCents, unknownCents, held, d7, d14, d30, first, paidCount, biggest] = await Promise.all([
    sum({ paymentStatus: { in: ["UNPAID", "AWAITING_FUNDS", "MANUAL"] } }),
    sum({ paymentStatus: { in: ["PAYMENT_UNKNOWN", "PAYING"] } }),
    db.checkoutReservation.aggregate({ where: { supplierId: s.id, status: "ACTIVE" }, _sum: { supplierCostCents: true, shippingCents: true } }),
    sum({ paymentStatus: "PAID", paidAt: { gte: new Date(now.getTime() - 7 * DAY) } }),
    sum({ paymentStatus: "PAID", paidAt: { gte: new Date(now.getTime() - 14 * DAY) } }),
    sum({ paymentStatus: "PAID", paidAt: { gte: new Date(now.getTime() - 30 * DAY) } }),
    db.supplierOrder.findFirst({ where: { supplierId: s.id, paymentStatus: "PAID" }, orderBy: { paidAt: "asc" }, select: { paidAt: true } }),
    db.supplierOrder.count({ where: { supplierId: s.id, paymentStatus: "PAID", paidAt: { gte: new Date(now.getTime() - 30 * DAY) } } }),
    db.supplierOrder.findFirst({ where: { supplierId: s.id, paymentStatus: "PAID", paidAt: { gte: new Date(now.getTime() - 30 * DAY) } }, orderBy: { costCents: "desc" }, select: { costCents: true } }),
  ]);
  const reservationsCents = (held._sum.supplierCostCents ?? 0) + (held._sum.shippingCents ?? 0);
  const committed = owedCents + unknownCents + reservationsCents;
  const usableCents = s.walletCents === null ? null : s.walletCents - committed - settings.supplierReserveCents;
  const avg = { d7: Math.floor(d7 / 7), d14: Math.floor(d14 / 14), d30: Math.floor(d30 / 30) };
  const historyDays = first?.paidAt ? Math.floor((now.getTime() - first.paidAt.getTime()) / DAY) : 0;
  const forecast = historyDays >= 7 && paidCount >= 5 && usableCents !== null;
  const rate = Math.max(avg.d7, avg.d14, avg.d30);
  const daysAt = (perDay: number, cash: number | null) => (cash === null || perDay <= 0 ? null : Math.max(0, Math.floor(cash / perDay)));
  const shock = Math.max((biggest?.costCents ?? 0) * 3, 5_000);
  const scenarios: Scenario[] = forecast ? [
    { label: "At current order volume", perDayCents: rate, days: daysAt(rate, usableCents) },
    { label: "If orders double", perDayCents: rate * 2, days: daysAt(rate * 2, usableCents) },
    { label: "If orders grow five times", perDayCents: rate * 5, days: daysAt(rate * 5, usableCents) },
    { label: `After an unexpected $${(shock / 100).toFixed(0)} cost`, perDayCents: rate, days: daysAt(rate, usableCents! - shock) },
  ] : [];
  const targetCents = settings.walletTargetCents > 0 ? settings.walletTargetCents : settings.supplierReserveCents + 14 * rate;
  return {
    code, walletCents: s.walletCents, checkedAt: s.walletCheckedAt, owedCents, unknownCents, reservationsCents,
    reserveCents: settings.supplierReserveCents, usableCents, avg, forecast,
    forecastNote: forecast ? `Based on ${paidCount} supplier orders in the last 30 days.` : `No forecast yet: needs a week of sales and at least 5 paid supplier orders (now ${paidCount}).`,
    scenarios, targetCents,
    topUpToTargetCents: s.walletCents === null ? null : Math.max(0, targetCents + committed - s.walletCents),
    topUpUrl: CJ_WALLET_URL,
  };
}

/** One alert (kept open, not repeated) when the wallet will run out within a few days at current volume. */
export async function warnWalletRunway(db: PrismaClient, now = new Date()) {
  const f = await supplierFunding(db, "cj", now);
  const days = f?.scenarios[0]?.days;
  if (!f || days === null || days === undefined || days > CRITICAL_DAYS) return null;
  await raiseAlert(db, {
    kind: "supplier_wallet_low", dedupeKey: "wallet-runway:cj", severity: "needs_attention",
    subject: `CJ wallet runs out in about ${days} day${days === 1 ? "" : "s"}`,
    message: `Usable $${((f.usableCents ?? 0) / 100).toFixed(2)} at about $${(f.scenarios[0].perDayCents / 100).toFixed(2)} a day. Adding $${((f.topUpToTargetCents ?? 0) / 100).toFixed(2)} reaches your target. Top up: ${f.topUpUrl}`,
  }, now);
  return days;
}
