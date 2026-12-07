import type { PrismaClient } from "@prisma/client";
import { getPricingPolicy } from "../commerce/policy";
import { money } from "../format";
import { siteUrl } from "./layout";
import { raiseAlert } from "../automation/alerts";
import { raiseOwnerAlert } from "./owner-alerts";
import { enqueueEmail } from "./outbox";
import { getEmailSettings } from "./settings";
import type { TemplateName } from "./templates";

export type AlertKind = "job_failure" | "recall" | "low_margin" | "stuck_order";
const TEMPLATE: Record<AlertKind, TemplateName> = { job_failure: "admin_job_failure", recall: "admin_recall", low_margin: "admin_low_margin", stuck_order: "admin_stuck_order" };

export interface AlertInput { title: string; summary: string; details?: [string, string][]; adminPath?: string }

/**
 * Queues one alert to the owner's alert address (Admin > Email). `eventKey` decides how often an alert repeats:
 * use a stable id for one-time alerts and an hour/day bucket for recurring ones. No address set = nothing queued.
 */
export async function alertAdmin(db: PrismaClient, kind: AlertKind, eventKey: string, a: AlertInput): Promise<{ queued: boolean; reason?: string }> {
  const s = await getEmailSettings(db);
  if (!s.adminAlertEmail) return { queued: false, reason: "no admin alert address configured" };
  const r = await enqueueEmail(db, {
    template: TEMPLATE[kind], eventKey, to: s.adminAlertEmail,
    payload: { title: a.title, summary: a.summary, details: a.details ?? [], url: a.adminPath ? `${siteUrl()}${a.adminPath}` : undefined },
  });
  return r.queued ? { queued: true } : { queued: false, reason: r.reason };
}

/** Product recall hook for the compliance recall job: an open alert plus an owner email (needs attention). */
export const alertRecall = (db: PrismaClient, r: { recallId: string; productTitle: string; source: string; action?: string }) =>
  raiseOwnerAlert(db, {
    kind: "recall", dedupeKey: `recall:${r.recallId}`, subject: `Recall: ${r.productTitle}`,
    message: `${r.action ?? "A listed product matches a recall notice. Review it before relisting."} Source: ${r.source}. Recall id: ${r.recallId}.`,
  });

/** Collects every `error` string found anywhere inside a job result. */
export function extractJobErrors(result: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 6 || result === null || typeof result !== "object") return out;
  if (Array.isArray(result)) { for (const r of result) extractJobErrors(r, out, depth + 1); return out; }
  for (const [k, v] of Object.entries(result as Record<string, unknown>)) {
    if (k === "error" && typeof v === "string") out.push(v);
    else if (k === "errors" && Array.isArray(v)) for (const e of v) out.push(typeof e === "string" ? e : JSON.stringify(e));
    else extractJobErrors(v, out, depth + 1);
  }
  return out;
}

/** One alert per job per UTC hour, however many times that job fails inside the hour. */
export async function alertJobFailure(db: PrismaClient, job: string, errors: string[], now = new Date()) {
  if (errors.length === 0) return { queued: false, reason: "no errors" };
  const bucket = now.toISOString().slice(0, 13);
  return alertAdmin(db, "job_failure", `${job}:${bucket}`, {
    title: `Job failed: ${job}`,
    summary: `${errors.length} error${errors.length === 1 ? "" : "s"} while running the ${job} job.`,
    details: [["Job", job], ...errors.slice(0, 5).map((e, i) => [`Error ${i + 1}`, e.slice(0, 300)] as [string, string]), ["Time (UTC)", now.toISOString().slice(0, 16).replace("T", " ")]],
    adminPath: "/admin/settings",
  });
}

/**
 * Things only the email system can see. Stuck and failed orders are detected by the automation watchdog (its
 * alerts reach the owner through the owner-alert rules), so they are not repeated here.
 *  - orders sold under the minimum profit become warnings (daily digest, never one email per order);
 *  - customer emails that failed every retry become ONE needs-attention alert, resolved when none remain.
 */
export async function scanAdminAlerts(db: PrismaClient, now = new Date()): Promise<{ lowMargin: number; deadEmails: number }> {
  const out = { lowMargin: 0, deadEmails: 0 };
  const policy = await getPricingPolicy(db);
  const low = await db.orderProfit.findMany({ where: { estProfitCents: { lt: policy.minProfitCents }, estimatedAt: { gt: new Date(now.getTime() - 7 * 86_400_000) } }, include: { order: { select: { number: true } } }, take: 50 });
  for (const p of low) {
    if (p.estProfitCents === null) continue;
    await raiseAlert(db, { kind: "order.low-margin", dedupeKey: `order.low-margin:${p.orderId}`, subject: `Order ${p.order.number}`, message: `Estimated profit ${money(p.estProfitCents)} is below the minimum ${money(policy.minProfitCents)}.` }, now);
    out.lowMargin++;
  }
  const dead = await db.emailMessage.findMany({ where: { status: "DEAD", category: { not: "ADMIN" }, createdAt: { gt: new Date(now.getTime() - 7 * 86_400_000) } }, select: { template: true, lastError: true }, take: 100 });
  if (dead.length > 0) {
    await raiseOwnerAlert(db, { kind: "email.dead", dedupeKey: "email.dead", subject: `${dead.length} customer email${dead.length === 1 ? "" : "s"} could not be delivered`, message: `Every retry failed (latest: ${(dead[0].lastError ?? "unknown").slice(0, 200)}). Fix the provider settings, then requeue them from Admin > Email.` }, now);
    out.deadEmails = dead.length;
  } else {
    await db.automationAlert.updateMany({ where: { dedupeKey: "email.dead", resolvedAt: null }, data: { resolvedAt: now } });
  }
  return out;
}
