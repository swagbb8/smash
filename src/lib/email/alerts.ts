import type { PrismaClient } from "@prisma/client";
import { getPricingPolicy } from "../commerce/policy";
import { money } from "../format";
import { siteUrl } from "./layout";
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

/** Product recall hook for the compliance recall job. */
export const alertRecall = (db: PrismaClient, r: { recallId: string; productTitle: string; source: string; action?: string }) =>
  alertAdmin(db, "recall", r.recallId, {
    title: `Recall: ${r.productTitle}`,
    summary: r.action ?? "A listed product matches a recall notice. Review it before relisting.",
    details: [["Product", r.productTitle], ["Source", r.source], ["Recall id", r.recallId]],
    adminPath: "/admin/products",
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

export const STUCK_AFTER_HOURS = 24;

/**
 * Looks for things only a human can fix and queues one alert per item (the item's id is the event key, so a
 * scan every few minutes never repeats itself): paid orders that stopped moving, supplier submissions whose
 * retries ran out, orders sold below the minimum profit, and customer emails that died.
 */
export async function scanAdminAlerts(db: PrismaClient, now = new Date()): Promise<{ stuck: number; flagged: number; lowMargin: number; deadEmails: number }> {
  const s = await getEmailSettings(db);
  const out = { stuck: 0, flagged: 0, lowMargin: 0, deadEmails: 0 };
  if (!s.adminAlertEmail) return out;
  const q = async (p: ReturnType<typeof alertAdmin>) => ((await p).queued ? 1 : 0);

  const cutoff = new Date(now.getTime() - STUCK_AFTER_HOURS * 3_600_000);
  const stuck = await db.order.findMany({ where: { status: { in: ["PAID", "ON_HOLD", "SUBMITTED_TO_SUPPLIER"] }, updatedAt: { lt: cutoff } }, select: { id: true, number: true, status: true, updatedAt: true }, take: 50 });
  for (const o of stuck) {
    out.stuck += await q(alertAdmin(db, "stuck_order", `${o.id}:${o.status}`, {
      title: `Order ${o.number} stuck in ${o.status}`, summary: `This order has not changed for more than ${STUCK_AFTER_HOURS} hours.`,
      details: [["Order", o.number], ["Status", o.status], ["Last change (UTC)", o.updatedAt.toISOString().slice(0, 16).replace("T", " ")]], adminPath: "/admin/orders",
    }));
  }
  const flagged = await db.supplierOrder.findMany({ where: { flaggedAt: { not: null }, status: "FAILED" }, include: { order: { select: { number: true } }, supplier: { select: { code: true } } }, take: 50 });
  for (const f of flagged) {
    out.flagged += await q(alertAdmin(db, "stuck_order", `so:${f.id}`, {
      title: `Supplier submission failed for ${f.order.number}`, summary: "Automatic retries are exhausted. The order needs your attention.",
      details: [["Order", f.order.number], ["Supplier", f.supplier.code], ["Attempts", String(f.attempts)], ["Last error", (f.lastError ?? "").slice(0, 300)]], adminPath: "/admin/orders",
    }));
  }
  const policy = await getPricingPolicy(db);
  const low = await db.orderProfit.findMany({ where: { estProfitCents: { lt: policy.minProfitCents }, estimatedAt: { gt: new Date(now.getTime() - 7 * 86_400_000) } }, include: { order: { select: { number: true } } }, take: 50 });
  for (const p of low) {
    if (p.estProfitCents === null) continue;
    out.lowMargin += await q(alertAdmin(db, "low_margin", p.orderId, {
      title: `Low margin on order ${p.order.number}`, summary: "Estimated profit is below your minimum profit per order.",
      details: [["Order", p.order.number], ["Estimated profit", money(p.estProfitCents)], ["Minimum", money(policy.minProfitCents)]], adminPath: "/admin/finance",
    }));
  }
  const dead = await db.emailMessage.findMany({ where: { status: "DEAD", category: { not: "ADMIN" }, createdAt: { gt: new Date(now.getTime() - 7 * 86_400_000) } }, take: 50 });
  for (const m of dead) {
    out.deadEmails += await q(alertAdmin(db, "job_failure", `email:${m.id}`, {
      title: `Email could not be delivered: ${m.template}`, summary: "The message failed every retry. Fix the cause and requeue it from Admin > Email.",
      details: [["Template", m.template], ["Last error", (m.lastError ?? "").slice(0, 300)]], adminPath: "/admin/email",
    }));
  }
  return out;
}
