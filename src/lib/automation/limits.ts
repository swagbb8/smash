import type { AutomationSettings, PrismaClient } from "@prisma/client";
import { raiseAlert, resolveAlerts } from "./alerts";
import { transitionOrder } from "../payments/order-state";
import { startOfOwnerDay } from "./time";
import { JOB_NAMES } from "./cycle-names";

/**
 * Owner-editable automation limits. These sit on top of the hard safety gates in commerce/controls.ts (owner
 * authorisation, per-order and daily caps, emergency shutdown), which still apply to every supplier order:
 * whichever is stricter wins. Hitting one of these limits never spends anything; it holds the order as
 * AWAITING_APPROVAL and raises an alert, and the owner approves held orders from /admin/automation.
 */

export const SETTINGS_BOUNDS = {
  maxSupplierSpendPerDayCents: [0, 10_000_000],
  maxSpendPerOrderCents: [0, 1_000_000],
  maxOrdersPerHour: [0, 10_000],
  maxPriceChangePct: [0, 1000],
  maxNewProductsPerDay: [0, 1_000_000],
  supplierSuspendBelowScore: [0, 100],
  supplierMinSample: [1, 10_000],
  lateShipmentDays: [1, 60],
} as const;
export type NumericSetting = keyof typeof SETTINGS_BOUNDS;

export async function getAutomationSettings(db: PrismaClient): Promise<AutomationSettings> {
  return db.automationSettings.upsert({ where: { id: "singleton" }, update: {}, create: {} });
}

export function validateSettings(input: Partial<Record<NumericSetting, number>>): { ok: true } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  for (const [k, v] of Object.entries(input) as [NumericSetting, number][]) {
    const [lo, hi] = SETTINGS_BOUNDS[k];
    if (!Number.isFinite(v) || v < lo || v > hi) errors.push(`${k} must be between ${lo} and ${hi}`);
  }
  return errors.length ? { ok: false, errors } : { ok: true };
}

/** Saves limits and per-job switches; writes one audit entry with every changed value (before and after). */
export async function saveAutomationSettings(
  db: PrismaClient,
  patch: Partial<Record<NumericSetting, number>> & { jobEnabled?: Record<string, boolean> },
  actor = "owner",
) {
  const { jobEnabled, ...nums } = patch;
  const v = validateSettings(nums);
  if (!v.ok) throw new Error(v.errors.join("; "));
  const before = await getAutomationSettings(db);
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const [k, val] of Object.entries(nums)) {
    const old = (before as unknown as Record<string, unknown>)[k];
    if (old !== val) changes[k] = { from: old, to: val };
  }
  const oldJobs = (before.jobEnabled ?? {}) as Record<string, boolean>;
  let jobs = oldJobs;
  if (jobEnabled) {
    jobs = { ...oldJobs };
    for (const [j, on] of Object.entries(jobEnabled)) {
      if (!(JOB_NAMES as string[]).includes(j)) continue;
      if ((oldJobs[j] ?? true) !== on) changes[`job:${j}`] = { from: oldJobs[j] ?? true, to: on };
      jobs[j] = on;
    }
  }
  const saved = await db.automationSettings.update({ where: { id: "singleton" }, data: { ...nums, jobEnabled: jobs } });
  if (jobEnabled) {
    // Job switches drive JobState.paused, so the scheduler, cron and worker all honour them.
    for (const [j, on] of Object.entries(jobEnabled)) {
      if (!(JOB_NAMES as string[]).includes(j)) continue;
      await db.jobState.upsert({ where: { job: j }, update: { paused: !on }, create: { job: j, paused: !on } });
    }
  }
  if (Object.keys(changes).length) await db.auditLog.create({ data: { actor, action: "automation.settings", detail: JSON.parse(JSON.stringify(changes)) } });
  return { saved, changes };
}

/** Keeps the settings' job switch in step when the owner pauses or resumes a job from the job table. */
export async function mirrorJobSwitch(db: PrismaClient, job: string, enabled: boolean, actor = "owner") {
  const s = await getAutomationSettings(db);
  const jobs = { ...((s.jobEnabled ?? {}) as Record<string, boolean>), [job]: enabled };
  await db.automationSettings.update({ where: { id: "singleton" }, data: { jobEnabled: jobs } });
  await db.auditLog.create({ data: { actor, action: "automation.settings", detail: { [`job:${job}`]: { from: !enabled, to: enabled } } } });
}

export type LimitDecision = { hold: false } | { hold: true; limit: "spend-per-order" | "spend-per-day" | "orders-per-hour" | "manual-mode"; detail: string };

const COMMITTED = ["PENDING", "SUBMITTED", "CONFIRMED", "SHIPPED"] as const;

/** Decides whether an automatic supplier submission of `estCostCents` may go ahead under the owner's limits. */
export async function checkOrderLimits(db: PrismaClient, estCostCents: number, now = new Date(), s?: AutomationSettings): Promise<LimitDecision> {
  const settings = s ?? (await getAutomationSettings(db));
  const $ = (c: number) => `$${(c / 100).toFixed(2)}`;
  if (estCostCents > settings.maxSpendPerOrderCents) {
    return { hold: true, limit: "spend-per-order", detail: `supplier cost ${$(estCostCents)} is over the per-order limit of ${$(settings.maxSpendPerOrderCents)}` };
  }
  const spent = await db.supplierOrder.aggregate({ _sum: { costCents: true }, where: { createdAt: { gte: startOfOwnerDay(now) }, status: { in: [...COMMITTED] } } });
  const today = spent._sum.costCents ?? 0;
  if (today + estCostCents > settings.maxSupplierSpendPerDayCents) {
    return { hold: true, limit: "spend-per-day", detail: `today's supplier spend ${$(today)} + ${$(estCostCents)} would pass the daily limit of ${$(settings.maxSupplierSpendPerDayCents)}` };
  }
  const recent = await db.supplierOrder.findMany({ where: { createdAt: { gte: new Date(now.getTime() - 3_600_000) }, status: { in: [...COMMITTED] } }, select: { orderId: true }, distinct: ["orderId"] });
  if (recent.length >= settings.maxOrdersPerHour) {
    return { hold: true, limit: "orders-per-hour", detail: `${recent.length} orders were sent to suppliers in the last hour (limit ${settings.maxOrdersPerHour})` };
  }
  return { hold: false };
}

export async function isApproved(db: PrismaClient, orderId: string): Promise<boolean> {
  const a = await db.orderApproval.findUnique({ where: { orderId } });
  return !!a?.approvedAt;
}

/** Holds an order for the owner. Nothing is sent to any supplier. */
export async function holdOrderForApproval(db: PrismaClient, orderId: string, d: Extract<LimitDecision, { hold: true }>, now = new Date()) {
  const order = await db.order.findUniqueOrThrow({ where: { id: orderId }, select: { number: true, status: true } });
  await db.orderApproval.upsert({ where: { orderId }, update: { limit: d.limit, detail: d.detail, heldAt: now, approvedAt: null, approvedBy: null }, create: { orderId, limit: d.limit, detail: d.detail, heldAt: now } });
  if (order.status !== "AWAITING_APPROVAL") {
    await transitionOrder(db, orderId, "AWAITING_APPROVAL", { type: "AWAITING_APPROVAL", message: `held for owner approval: ${d.detail}` });
  }
  await raiseAlert(db, {
    kind: "limit.reached", dedupeKey: `limit.reached:${d.limit}`, subject: `Limit reached: ${d.limit}`,
    message: `Automatic supplier orders are paused by the ${d.limit} limit. Latest: order ${order.number} (${d.detail}). Approve held orders on the Automation page or raise the limit.`,
    detail: { orderId, limit: d.limit },
  }, now);
}

/**
 * Owner approval: the order returns to PAID and is submitted by the next fulfil run without the automation limits.
 * The hard gates (supplier orders authorised, caps, kill switch) still apply, so approval alone never spends money.
 */
export async function approveHeldOrder(db: PrismaClient, orderId: string, actor = "owner", now = new Date()) {
  const a = await db.orderApproval.findUnique({ where: { orderId } });
  if (!a) throw new Error("this order is not held");
  await db.orderApproval.update({ where: { orderId }, data: { approvedAt: now, approvedBy: actor } });
  await transitionOrder(db, orderId, "PAID", { type: "APPROVED", message: `approved by ${actor} (was held: ${a.detail})` });
  await db.auditLog.create({ data: { actor, action: "order.approve", detail: { orderId, limit: a.limit } } });
  const stillHeld = await db.order.count({ where: { status: "AWAITING_APPROVAL" } });
  if (stillHeld === 0) await resolveAlerts(db, "limit.reached:spend-", now).then(() => resolveAlerts(db, "limit.reached:orders-", now));
}
