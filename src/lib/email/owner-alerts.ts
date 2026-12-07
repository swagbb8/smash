import type { Prisma, PrismaClient } from "@prisma/client";
import { siteUrl } from "./layout";
import { enqueueEmail } from "./outbox";

type Db = PrismaClient | Prisma.TransactionClient;

export type OwnerSeverity = "needs_attention" | "warning" | "info";

/** The shape the automation runtime hands over. `severity` and `notifyOwner` are optional: older rows have neither. */
export interface OwnerAlertInput {
  kind: string;
  dedupeKey: string;
  subject: string;
  message: string;
  severity?: string | null;
  notifyOwner?: boolean | null;
  occurrences?: number;
  createdAt?: Date;
  lastSeenAt?: Date;
}

/** Minimum gap between two emails about the same alert key. */
export const OWNER_ALERT_INTERVAL_MS = 6 * 3_600_000;
/** Warnings are summarised once a day, at or after this UTC hour. */
export const DIGEST_HOUR_UTC = 14;
export const WORKER_DOWN_AFTER_MS = 15 * 60_000;

const NEEDS_ATTENTION_KINDS = new Set([
  "job.dead", "order.failed", "order.stuck", "supplier.suspended", "product.hidden", "spend.limit", "recall", "worker.down", "email.dead",
]);

/**
 * Severity of an alert. An explicit `severity` on the alert wins. Otherwise: things that need a decision or stop
 * money moving need attention; things that retry by themselves are warnings (digest only).
 * Supplier submissions that failed after every retry are the one "stuck" case that needs the owner now.
 */
export function severityOf(a: Pick<OwnerAlertInput, "kind" | "dedupeKey" | "severity">): OwnerSeverity {
  if (a.severity === "needs_attention" || a.severity === "warning" || a.severity === "info") return a.severity;
  if (a.kind === "supplier-order.stuck") return a.dedupeKey.includes(":flagged:") ? "needs_attention" : "warning";
  return NEEDS_ATTENTION_KINDS.has(a.kind) ? "needs_attention" : "warning";
}

async function ownerAddress(db: Db): Promise<string | null> {
  // Read-only on purpose: this runs inside other jobs' transactions, where a failed insert would poison them.
  const s = await db.emailSettings.findUnique({ where: { id: "singleton" }, select: { adminAlertEmail: true } });
  return s?.adminAlertEmail ?? null;
}

export type OwnerAlertResult = { queued: true; id: string } | { queued: false; reason: string };

/**
 * Queues one "needs attention" email for an alert. Rules:
 *  - only severity needs_attention is emailed; warnings wait for the daily digest;
 *  - nothing is queued without an owner address (Admin > Email), or when the alert says notifyOwner:false;
 *  - at most one email per alert key per 6 hours: an exact-window guard in the outbox's unique key, plus a
 *    lookup of the last email for that key, so a window boundary cannot produce two emails seconds apart.
 */
export async function enqueueOwnerAlert(db: Db, a: OwnerAlertInput, now = new Date()): Promise<OwnerAlertResult> {
  if (a.notifyOwner === false) return { queued: false, reason: "notifyOwner is off" };
  const sev = severityOf(a);
  if (sev !== "needs_attention") return { queued: false, reason: sev === "warning" ? "warning: goes in the daily digest" : "info" };
  const to = await ownerAddress(db);
  if (!to) return { queued: false, reason: "no owner alert address configured" };

  const since = new Date(now.getTime() - OWNER_ALERT_INTERVAL_MS);
  const recent = await db.emailMessage.findFirst({
    where: { template: "owner_alert", createdAt: { gt: since }, payload: { path: ["dedupeKey"], equals: a.dedupeKey } },
    select: { id: true },
  });
  if (recent) return { queued: false, reason: "already emailed within 6 hours" };

  const bucket = Math.floor(now.getTime() / OWNER_ALERT_INTERVAL_MS);
  const r = await enqueueEmail(db, {
    template: "owner_alert",
    eventKey: `${a.dedupeKey}:${bucket}`,
    to,
    payload: {
      dedupeKey: a.dedupeKey, kind: a.kind, title: a.subject, summary: a.message.slice(0, 1000),
      details: [["What", a.kind], ["Times seen", String(a.occurrences ?? 1)], ["First seen (UTC)", fmt(a.createdAt ?? now)], ["Last seen (UTC)", fmt(a.lastSeenAt ?? now)]],
      url: `${siteUrl()}/admin/automation`,
    },
  });
  return r.queued ? { queued: true, id: r.id } : { queued: false, reason: r.reason };
}

const fmt = (d: Date) => d.toISOString().slice(0, 16).replace("T", " ");

/**
 * Opens (or bumps) an AutomationAlert and offers it to the owner-email rules. Use this from code that is not
 * inside the job runtime (sync, fulfilment, payments, compliance). Never throws into the caller.
 */
export async function raiseOwnerAlert(db: PrismaClient, a: { kind: string; dedupeKey: string; subject: string; message: string; detail?: Prisma.InputJsonValue; severity?: OwnerSeverity }, now = new Date()): Promise<OwnerAlertResult> {
  try {
    const { raiseAlert } = await import("../automation/alerts");
    const row = await raiseAlert(db, a, now);
    return await enqueueOwnerAlert(db, { ...a, occurrences: row.occurrences, createdAt: row.createdAt, lastSeenAt: row.lastSeenAt }, now);
  } catch (e) {
    console.error("owner alert failed:", (e as Error).message);
    return { queued: false, reason: (e as Error).message };
  }
}

/** Worker liveness: the worker leaves JobRun rows with trigger "worker". None for 15 minutes (after at least one ever) means it is down. */
export async function detectWorkerDown(db: PrismaClient, now = new Date()): Promise<"down" | "up" | "never-ran" | "paused"> {
  const ever = await db.jobRun.findFirst({ where: { trigger: "worker" }, orderBy: { startedAt: "desc" }, select: { startedAt: true } });
  if (!ever) return "never-ran";
  const watchdog = await db.jobState.findUnique({ where: { job: "watchdog" }, select: { paused: true } });
  if (watchdog?.paused) return "paused";
  return now.getTime() - ever.startedAt.getTime() > WORKER_DOWN_AFTER_MS ? "down" : "up";
}

export interface SweepReport { emailed: number; workerDown: string; digest: "sent" | "queued-already" | "none" | "not-yet" }

/**
 * Run by the email job every minute (and by any external cron hitting mode=email, which is what notices a dead
 * worker). 1) worker-down check; 2) every open needs-attention alert is offered to the 6-hour rule; 3) the daily digest.
 */
export async function runOwnerAlertSweep(db: PrismaClient, now = new Date()): Promise<SweepReport> {
  const workerDown = await detectWorkerDown(db, now);
  if (workerDown === "down") {
    await raiseOwnerAlert(db, { kind: "worker.down", dedupeKey: "worker.down", subject: "Automation worker is not running", message: `No worker has run a job for more than ${WORKER_DOWN_AFTER_MS / 60_000} minutes. Orders will not be fulfilled and tracking will not update until it is back. Check the host running scripts/worker.ts.` }, now);
  } else if (workerDown === "up") {
    await db.automationAlert.updateMany({ where: { dedupeKey: "worker.down", resolvedAt: null }, data: { resolvedAt: now } });
  }
  const open = await db.automationAlert.findMany({ where: { resolvedAt: null, acknowledgedAt: null }, orderBy: { createdAt: "asc" }, take: 200 });
  let emailed = 0;
  for (const row of open) {
    const r = await enqueueOwnerAlert(db, { ...row, severity: (row as { severity?: string | null }).severity, notifyOwner: (row as { notifyOwner?: boolean | null }).notifyOwner }, now);
    if (r.queued) emailed++;
  }
  return { emailed, workerDown, digest: await queueDailyDigest(db, now) };
}

/** One digest per UTC day listing open warnings seen in the last 24 hours. Nothing to report = no email. */
export async function queueDailyDigest(db: PrismaClient, now = new Date()): Promise<SweepReport["digest"]> {
  if (now.getUTCHours() < DIGEST_HOUR_UTC) return "not-yet";
  const to = await ownerAddress(db);
  if (!to) return "none";
  const since = new Date(now.getTime() - 24 * 3_600_000);
  const rows = await db.automationAlert.findMany({ where: { resolvedAt: null, acknowledgedAt: null, lastSeenAt: { gt: since } }, orderBy: { lastSeenAt: "desc" }, take: 100 });
  const warnings = rows.filter((r) => severityOf({ ...r, severity: (r as { severity?: string | null }).severity }) === "warning" && (r as { notifyOwner?: boolean | null }).notifyOwner !== false);
  if (warnings.length === 0) return "none";
  const day = now.toISOString().slice(0, 10);
  const r = await enqueueEmail(db, {
    template: "owner_digest", eventKey: day, to,
    payload: { day, count: warnings.length, items: warnings.slice(0, 20).map((w) => ({ title: w.subject, message: w.message.slice(0, 200), seen: String(w.occurrences) })), url: `${siteUrl()}/admin/automation` },
  });
  return r.queued ? "sent" : "queued-already";
}
