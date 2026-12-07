import type { Prisma, PrismaClient } from "@prisma/client";

type Client = PrismaClient | Prisma.TransactionClient;

/**
 * Opens an alert, or bumps the existing open one with the same dedupeKey so a failing job produces one alert
 * with a growing count rather than hundreds of rows.
 */
export async function raiseAlert(db: Client, a: { kind: string; dedupeKey: string; subject: string; message: string; detail?: Prisma.InputJsonValue }, now = new Date()) {
  const open = await db.automationAlert.findFirst({ where: { dedupeKey: a.dedupeKey, resolvedAt: null } });
  if (open) {
    return db.automationAlert.update({ where: { id: open.id }, data: { lastSeenAt: now, occurrences: { increment: 1 }, message: a.message, detail: a.detail } });
  }
  return db.automationAlert.create({ data: { kind: a.kind, dedupeKey: a.dedupeKey, subject: a.subject, message: a.message, detail: a.detail, createdAt: now, lastSeenAt: now } });
}

export async function resolveAlerts(db: Client, dedupeKeyPrefix: string, now = new Date()) {
  return (await db.automationAlert.updateMany({ where: { dedupeKey: { startsWith: dedupeKeyPrefix }, resolvedAt: null }, data: { resolvedAt: now } })).count;
}
