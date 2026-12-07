import type { PrismaClient } from "@prisma/client";
import { startOfOwnerDay } from "./time";
import { recoverStaleLeases } from "./jobs";
import { ACCOUNTED_ORDER_STATUSES } from "../finance/profit";

/* Read models for /admin/automation. Everything here only reads, except startupRecovery. */

const UNFULFILLED = ["PAID", "ON_HOLD", "AWAITING_APPROVAL"] as const;

export interface Activity {
  ordersToday: number;
  revenueTodayCents: number;
  paidUnfulfilled: number;
  awaitingApproval: number;
  jobsRunning: string[];
  events: { at: string; kind: string; text: string }[];
}

/** Today's numbers (owner's time zone) and the last 20 business events (order events and owner/automation actions). */
export async function activitySummary(db: PrismaClient, now = new Date()): Promise<Activity> {
  const since = startOfOwnerDay(now);
  const [ordersToday, revenue, paidUnfulfilled, awaitingApproval, running, orderEvents, audits] = await Promise.all([
    db.order.count({ where: { createdAt: { gte: since }, status: { in: ACCOUNTED_ORDER_STATUSES } } }),
    db.order.aggregate({ _sum: { totalCents: true }, where: { createdAt: { gte: since }, status: { in: ACCOUNTED_ORDER_STATUSES } } }),
    db.order.count({ where: { status: { in: [...UNFULFILLED] } } }),
    db.order.count({ where: { status: "AWAITING_APPROVAL" } }),
    db.jobState.findMany({ where: { leaseExpiresAt: { gt: now } }, select: { job: true } }),
    db.orderEvent.findMany({ orderBy: { createdAt: "desc" }, take: 20, select: { createdAt: true, type: true, message: true, order: { select: { number: true } } } }),
    db.auditLog.findMany({ where: { NOT: { action: { startsWith: "job." } } }, orderBy: { createdAt: "desc" }, take: 20, select: { createdAt: true, action: true, actor: true } }),
  ]);
  const events = [
    ...orderEvents.map((e) => ({ at: e.createdAt, kind: e.type, text: `Order ${e.order.number}: ${e.message}` })),
    ...audits.map((a) => ({ at: a.createdAt, kind: a.action, text: `${a.actor}: ${a.action}` })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, 20).map((e) => ({ at: e.at.toISOString(), kind: e.kind, text: e.text.slice(0, 200) }));
  return { ordersToday, revenueTodayCents: revenue._sum.totalCents ?? 0, paidUnfulfilled, awaitingApproval, jobsRunning: running.map((r) => r.job), events };
}

export interface Health {
  dbRoundTripMs: number | null;
  workerBeatAt: string | null;
  workerAgeMs: number | null;
  lastCronAt: string | null;
  alertsBySeverity: { needs_attention: number; warning: number; info: number };
  openErrors: number;
}

export async function healthSummary(db: PrismaClient, now = new Date()): Promise<Health> {
  let dbRoundTripMs: number | null = null;
  try {
    const t = performance.now();
    await db.$queryRaw`SELECT 1`;
    dbRoundTripMs = Math.round((performance.now() - t) * 10) / 10;
  } catch {
    dbRoundTripMs = null;
  }
  const [worker, cron, grouped, openErrors] = await Promise.all([
    db.opsHeartbeat.findUnique({ where: { name: "worker" } }),
    db.opsHeartbeat.findUnique({ where: { name: "cron" } }),
    db.automationAlert.groupBy({ by: ["severity"], where: { resolvedAt: null }, _count: { _all: true } }),
    db.errorEvent.count({ where: { resolvedAt: null } }),
  ]);
  const alertsBySeverity = { needs_attention: 0, warning: 0, info: 0 };
  for (const g of grouped) if (g.severity in alertsBySeverity) alertsBySeverity[g.severity as keyof typeof alertsBySeverity] = g._count._all;
  return {
    dbRoundTripMs,
    workerBeatAt: worker?.beatAt.toISOString() ?? null,
    workerAgeMs: worker ? now.getTime() - worker.beatAt.getTime() : null,
    lastCronAt: cron?.beatAt.toISOString() ?? null,
    alertsBySeverity,
    openErrors,
  };
}

export interface ImportEta {
  supplier: string;
  scannedThisPass: number;
  total: number | null;          // only when the supplier reports it
  percent: number | null;
  ratePerMin: number | null;     // products per minute while importing
  etaMinutes: number | null;     // wall-clock estimate from progress since the pass began
  status: "importing" | "complete" | "not started";
  resumePage: number | null;
  lastPassCompletedAt: string | null;
}

/**
 * Import progress and ETA per supplier. Rate = products read / time spent importing in the current pass (falling
 * back to the last full pass). Time remaining uses wall-clock progress since the pass began, because imports run in
 * bursts (one discover run every few hours), so it reflects the real schedule. Without a supplier-reported total,
 * percent and ETA are null ("unknown").
 */
export function computeEta(p: { supplier: string; passStartedAt: Date | null; passScanned: number; passActiveMs: number; totalReported: number | null; lastPassRatePerMin: number | null; lastPassCompletedAt: Date | null }, resumePage: number | null, now = new Date()): ImportEta {
  const rate = p.passScanned > 0 && p.passActiveMs > 0 ? p.passScanned / (p.passActiveMs / 60_000) : p.lastPassRatePerMin;
  const total = p.totalReported ?? null;
  const percent = total && total > 0 ? Math.min(100, Math.round((p.passScanned / total) * 1000) / 10) : null;
  let etaMinutes: number | null = null;
  if (total && p.passStartedAt && p.passScanned > 0) {
    const wallMin = Math.max(1 / 60, (now.getTime() - p.passStartedAt.getTime()) / 60_000);
    const wallRate = p.passScanned / wallMin;
    etaMinutes = Math.round(Math.max(0, total - p.passScanned) / wallRate);
  }
  const status = p.passStartedAt ? "importing" : p.lastPassCompletedAt ? "complete" : "not started";
  return { supplier: p.supplier, scannedThisPass: p.passScanned, total, percent, ratePerMin: rate === null ? null : Math.round(rate * 10) / 10, etaMinutes, status, resumePage, lastPassCompletedAt: p.lastPassCompletedAt?.toISOString() ?? null };
}

export async function importEtas(db: PrismaClient, now = new Date()): Promise<ImportEta[]> {
  const [rows, cursors] = await Promise.all([db.importProgress.findMany({ orderBy: { supplier: "asc" } }), db.discoveryCursor.findMany({ where: { keyword: "", completedAt: null } })]);
  const page = new Map(cursors.map((c) => [c.supplier, c.nextPage]));
  return rows.map((r) => computeEta(r, page.get(r.supplier) ?? null, now));
}

export interface CostWindow { label: string; days: number; operatingCents: number; supplierActualCents: number; supplierEstimatedCents: number; feesActualCents: number; feesEstimatedCents: number; dailyCostCents: number }

/**
 * Costs for today, 7 and 30 days, from the BI ledger:
 *   operating   Expense rows dated in the window, plus recurring (monthly) expenses pro-rated per day
 *   supplier    actual = SupplierOrder cost charged (submitted, confirmed, shipped); estimated = OrderProfit estimate at sale
 *   fees        actual = Stripe fees recorded from balance transactions; estimated = OrderProfit fee estimate
 * dailyCost = (operating + supplier actual + fees actual, or the estimate where no actual fee is recorded) / days.
 */
export async function costSummary(db: PrismaClient, now = new Date()): Promise<CostWindow[]> {
  const today = startOfOwnerDay(now);
  const windows = [
    { label: "Today", start: today, days: Math.max(1 / 24, (now.getTime() - today.getTime()) / 86_400_000) },
    { label: "7 days", start: new Date(now.getTime() - 7 * 86_400_000), days: 7 },
    { label: "30 days", start: new Date(now.getTime() - 30 * 86_400_000), days: 30 },
  ];
  const expenses = await db.expense.findMany({ where: { OR: [{ recurring: true }, { date: { gte: windows[2].start } }] } });
  const out: CostWindow[] = [];
  for (const w of windows) {
    let operating = 0;
    for (const e of expenses) {
      if (!e.recurring) { if (e.date >= w.start && e.date <= now) operating += e.amountCents; continue; }
      const from = Math.max(w.start.getTime(), e.date.getTime());
      if (from >= now.getTime()) continue;
      operating += Math.round((e.amountCents * 12 / 365) * ((now.getTime() - from) / 86_400_000));
    }
    const [supplier, est] = await Promise.all([
      db.supplierOrder.aggregate({ _sum: { costCents: true }, where: { createdAt: { gte: w.start }, status: { in: ["SUBMITTED", "CONFIRMED", "SHIPPED"] } } }),
      db.orderProfit.aggregate({ _sum: { estProductCostCents: true, estShippingCents: true, estPaymentFeeCents: true, stripeFeeCents: true }, where: { estimatedAt: { gte: w.start } } }),
    ]);
    const feesActual = est._sum.stripeFeeCents ?? 0;
    const feesEst = est._sum.estPaymentFeeCents ?? 0;
    const supplierActual = supplier._sum.costCents ?? 0;
    const total = operating + supplierActual + Math.max(feesActual, feesActual > 0 ? 0 : feesEst);
    out.push({ label: w.label, days: Math.round(w.days * 100) / 100, operatingCents: operating, supplierActualCents: supplierActual, supplierEstimatedCents: (est._sum.estProductCostCents ?? 0) + (est._sum.estShippingCents ?? 0), feesActualCents: feesActual, feesEstimatedCents: feesEst, dailyCostCents: Math.round(total / Math.max(1, w.days)) });
  }
  return out;
}

export interface StartupRecovery { at: string; recoveredJobs: string[]; resumedImports: { supplier: string; at: string }[] }

/**
 * Run once when a worker starts: frees leases left by a process that died, and makes discovery due at once when
 * an import was interrupted mid-pass, so it continues from its saved cursor instead of waiting hours.
 */
export async function startupRecovery(db: PrismaClient, now = new Date()): Promise<StartupRecovery> {
  const recoveredJobs = await recoverStaleLeases(db, now);
  const cursors = await db.discoveryCursor.findMany({ where: { completedAt: null, nextPage: { gt: 1 } } });
  const walks = await db.supplier.findMany({ where: { importCursor: { not: null } }, select: { code: true } });
  const resumedImports = [
    ...cursors.map((c) => ({ supplier: c.supplier, at: `${c.keyword ? `"${c.keyword}" ` : ""}page ${c.nextPage}` })),
    ...walks.map((w) => ({ supplier: w.code, at: "saved catalogue cursor" })),
  ];
  if (resumedImports.length) {
    await db.jobState.updateMany({ where: { job: "discover", paused: false, deadLetteredAt: null }, data: { nextRunAt: now } });
  }
  const summary = { at: now.toISOString(), recoveredJobs, resumedImports };
  await db.auditLog.create({ data: { actor: "worker", action: "worker.startup", detail: JSON.parse(JSON.stringify(summary)) } });
  return summary;
}
