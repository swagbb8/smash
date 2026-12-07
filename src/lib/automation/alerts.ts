import type { Prisma, PrismaClient } from "@prisma/client";

type Client = PrismaClient | Prisma.TransactionClient;
export type AlertSeverity = "info" | "warning" | "needs_attention";

/** Kinds whose default severity is not "warning". */
const DEFAULT_SEVERITY: Record<string, AlertSeverity> = {
  "job.dead": "needs_attention",
  "supplier.dead": "needs_attention",
  "order.failed": "needs_attention",
  "order.stuck": "needs_attention",
  "supplier-order.stuck": "needs_attention",
  "limit.reached": "needs_attention",
  "product.auto-hidden": "warning",
  "supplier.suspended": "needs_attention",
  "lease.recovered": "info",
  "worker.started": "info",
};

/**
 * Opens an alert, or bumps the existing open one with the same dedupeKey, so a repeating problem is one alert with
 * a growing count rather than hundreds of rows.
 */
export async function raiseAlert(
  db: Client,
  a: { kind: string; dedupeKey: string; subject: string; message: string; detail?: Prisma.InputJsonValue; severity?: AlertSeverity; notifyOwner?: boolean },
  now = new Date(),
) {
  const severity = a.severity ?? DEFAULT_SEVERITY[a.kind] ?? "warning";
  const open = await db.automationAlert.findFirst({ where: { dedupeKey: a.dedupeKey, resolvedAt: null } });
  if (open) {
    return db.automationAlert.update({ where: { id: open.id }, data: { lastSeenAt: now, occurrences: { increment: 1 }, message: a.message, detail: a.detail, severity } });
  }
  // Owner is told about warnings (daily digest) and needs_attention alerts (email); info alerts stay on the dashboard.
  const notifyOwner = a.notifyOwner ?? severity !== "info";
  const created = await db.automationAlert.create({ data: { kind: a.kind, severity, notifyOwner, dedupeKey: a.dedupeKey, subject: a.subject, message: a.message, detail: a.detail, createdAt: now, lastSeenAt: now } });
  // Delivery is not done here: the notifications email job sweeps open alerts every minute and applies its rules
  // (needs_attention by email with a 6-hour limit per key, warnings in the daily digest) through owner-notify.ts.
  return created;
}

export async function resolveAlerts(db: Client, dedupeKeyPrefix: string, now = new Date()) {
  return (await db.automationAlert.updateMany({ where: { dedupeKey: { startsWith: dedupeKeyPrefix }, resolvedAt: null }, data: { resolvedAt: now } })).count;
}
