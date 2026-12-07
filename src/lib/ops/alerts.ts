import type { PrismaClient } from "@prisma/client";
import { validateEnv } from "./env";

export type Severity = "critical" | "warning" | "info";
export interface Alert { id: string; severity: Severity; title: string; detail: string; href?: string }

export const BACKUP_MAX_AGE_HOURS = 26;
export const RESTORE_TEST_MAX_AGE_DAYS = 35;
export const WORKER_STALE_MINUTES = 10;

const H = 3_600_000;

/**
 * Computes the alerts shown on /admin/alerts. Everything is derived from stored facts, nothing is assumed:
 * when a signal cannot exist on this deployment (for example no worker on a serverless host) the alert says so
 * instead of staying silent.
 */
export async function collectAlerts(db: PrismaClient, env: Record<string, string | undefined> = process.env, now = new Date()): Promise<Alert[]> {
  const alerts: Alert[] = [];
  const production = env.NODE_ENV === "production";

  const report = validateEnv(env, { production: true });
  for (const i of report.errors) alerts.push({ id: `env:${i.code}`, severity: production ? "critical" : "warning", title: `Unsafe configuration: ${i.code}`, detail: i.message, href: "/admin/setup" });
  for (const i of report.warnings) alerts.push({ id: `env:${i.code}`, severity: "info", title: `Configuration: ${i.code}`, detail: i.message, href: "/admin/setup" });

  const controls = await db.controlSettings.findUnique({ where: { id: "singleton" } });
  if (controls?.emergencyShutdown) alerts.push({ id: "controls:shutdown", severity: "critical", title: "Emergency shutdown is ON", detail: "Checkout, supplier orders and the automation cycle are blocked.", href: "/admin/settings" });

  const dayAgo = new Date(now.getTime() - 24 * H);
  const openErrors = await db.errorEvent.findMany({ where: { resolvedAt: null, lastSeenAt: { gte: dayAgo } }, orderBy: { lastSeenAt: "desc" }, take: 20 });
  if (openErrors.length > 0) {
    const total = openErrors.reduce((n, e) => n + e.count, 0);
    alerts.push({ id: "errors:open", severity: "warning", title: `${openErrors.length} unresolved error type(s) in the last 24 hours`, detail: `${total} occurrences in total. Latest: ${openErrors[0].name}: ${openErrors[0].message.slice(0, 120)}` });
  }

  const hb = await db.opsHeartbeat.findUnique({ where: { name: "worker" } });
  const lastJob = await db.auditLog.findFirst({ where: { action: { startsWith: "job." } }, orderBy: { createdAt: "desc" } });
  const jobAgeMin = lastJob ? (now.getTime() - lastJob.createdAt.getTime()) / 60_000 : null;
  if (hb) {
    const age = (now.getTime() - hb.beatAt.getTime()) / 60_000;
    if (age > WORKER_STALE_MINUTES) alerts.push({ id: "worker:stale", severity: "critical", title: "Background worker has stopped reporting", detail: `Last heartbeat ${Math.round(age)} minutes ago. Paid orders will not be sent to suppliers until it runs again.` });
  } else if (jobAgeMin === null || jobAgeMin > 30) {
    alerts.push({ id: "worker:none", severity: production ? "warning" : "info", title: "No worker heartbeat and no recent automation job", detail: jobAgeMin === null ? "No automation job has ever run. Start scripts/worker.ts or schedule POST /api/cron." : `The last automation job ran ${Math.round(jobAgeMin)} minutes ago. If you use scheduled functions this is the only signal available.` });
  }

  const lastBackup = await db.backupRun.findFirst({ where: { kind: "backup", ok: true }, orderBy: { finishedAt: "desc" } });
  if (!lastBackup) alerts.push({ id: "backup:never", severity: production ? "critical" : "info", title: "No successful database backup is recorded", detail: "Run scripts/backup.sh and schedule it (see docs/deploy/BACKUPS.md). On a managed database, also confirm the provider's own backups." });
  else if (now.getTime() - lastBackup.finishedAt.getTime() > BACKUP_MAX_AGE_HOURS * H) alerts.push({ id: "backup:stale", severity: "critical", title: "Last successful backup is older than 26 hours", detail: `Finished ${lastBackup.finishedAt.toISOString()}.` });
  const failedBackup = await db.backupRun.findFirst({ where: { kind: "backup", ok: false, finishedAt: { gte: dayAgo } }, orderBy: { finishedAt: "desc" } });
  if (failedBackup) alerts.push({ id: "backup:failed", severity: "critical", title: "A backup run failed in the last 24 hours", detail: JSON.stringify(failedBackup.detail ?? {}).slice(0, 300) });
  const lastRestore = await db.backupRun.findFirst({ where: { kind: "restore-test", ok: true }, orderBy: { finishedAt: "desc" } });
  if (!lastRestore || now.getTime() - lastRestore.finishedAt.getTime() > RESTORE_TEST_MAX_AGE_DAYS * 24 * H) {
    alerts.push({ id: "backup:restore-untested", severity: production ? "warning" : "info", title: "Backups have not been restore-tested recently", detail: "A backup that has never been restored is a hope, not a backup. Run scripts/restore-test.sh monthly." });
  }

  const failedHooks = await db.webhookEvent.count({ where: { status: "FAILED", receivedAt: { gte: dayAgo } } });
  if (failedHooks > 0) alerts.push({ id: "webhooks:failed", severity: "warning", title: `${failedHooks} webhook event(s) failed in the last 24 hours`, detail: "The worker retries failed events with backoff. Persistent failures need a look." });

  const brokenSuppliers = await db.supplier.findMany({ where: { enabled: true, connectionStatus: "ERROR" }, select: { name: true } });
  for (const s of brokenSuppliers) alerts.push({ id: `supplier:${s.name}`, severity: "warning", title: `Supplier connection failing: ${s.name}`, detail: "The last connection test failed.", href: "/admin/connections" });

  const rank: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };
  return alerts.sort((a, b) => rank[a.severity] - rank[b.severity]);
}
