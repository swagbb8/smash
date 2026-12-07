import { refreshBrand } from "../ops/brand-runtime";
import type { PrismaClient } from "@prisma/client";
import { retryDelayMs } from "../automation/backoff";
import { formatFrom, cleanHeader } from "./addr";
import { renderFromPayload } from "./render";
import { chooseProvider } from "./providers";
import { getEmailConfig } from "./settings";
import { isSuppressed, suppress } from "./suppression";
import { isTemplateName } from "./templates";
import type { EmailCategory, OutgoingEmail } from "./types";

export const MAX_ATTEMPTS = 6;
export const LEASE_MS = 5 * 60_000;
const BACKOFF_BASE_MS = 60_000;
const BACKOFF_CAP_MS = 6 * 60 * 60_000;
export const SENSITIVE_RETENTION_MS = 24 * 3_600_000;
export const SCRUBBED = "[removed: this message contained a private link]";

export interface DeliveryReport { claimed: number; sent: number; retried: number; dead: number; suppressed: number }

interface Claimed { id: string; template: string; category: string; toEmail: string; payload: Record<string, unknown>; attempts: number; forceDevOutbox: boolean; sensitive: boolean }

/**
 * Takes up to `limit` due messages with a lease (FOR UPDATE SKIP LOCKED), so two workers never send the
 * same row. A worker that dies mid-send simply lets the lease expire and the row becomes due again.
 */
export async function claimDue(db: PrismaClient, now: Date, limit: number): Promise<Claimed[]> {
  const leaseEnd = new Date(now.getTime() + LEASE_MS);
  return db.$queryRaw<Claimed[]>`
    UPDATE "EmailMessage" SET "status" = 'SENDING', "lockedUntil" = ${leaseEnd}, "updatedAt" = ${now}
    WHERE "id" IN (
      SELECT "id" FROM "EmailMessage"
      WHERE ("status" = 'PENDING' AND "nextAttemptAt" <= ${now})
         OR ("status" = 'SENDING' AND "lockedUntil" < ${now})
      ORDER BY "nextAttemptAt" ASC LIMIT ${limit}
      FOR UPDATE SKIP LOCKED)
    RETURNING "id","template","category","toEmail","payload","attempts","forceDevOutbox","sensitive"`;
}

/**
 * Delivery job. For each due message: suppression check, render from fresh data, send through the chosen
 * provider, then record the outcome. Transient failures retry with exponential backoff (1 min doubling,
 * capped at 6 h) up to MAX_ATTEMPTS, then the message is DEAD and stays visible in the admin outbox.
 */
export async function runEmailDelivery(db: PrismaClient, opts: { now?: Date; limit?: number; fetchImpl?: typeof fetch } = {}): Promise<DeliveryReport> {
  await refreshBrand(db);
  const now = opts.now ?? new Date();
  const report: DeliveryReport = { claimed: 0, sent: 0, retried: 0, dead: 0, suppressed: 0 };
  const rows = await claimDue(db, now, opts.limit ?? 25);
  report.claimed = rows.length;
  const cfg = await getEmailConfig(db);

  for (const m of rows) {
    const category = m.category as EmailCategory;
    try {
      const why = await isSuppressed(db, m.toEmail, category);
      if (why) {
        await db.emailMessage.update({ where: { id: m.id }, data: { status: "SUPPRESSED", lockedUntil: null, lastError: `recipient suppressed: ${why}`, html: null, text: null } });
        report.suppressed++;
        continue;
      }
      if (!isTemplateName(m.template)) throw new PermanentError(`unknown template ${m.template}`);
      const rendered = await renderFromPayload(db, m.template, m.payload, m.toEmail);
      const choice = await chooseProvider(db, { forceDevOutbox: m.forceDevOutbox, fetchImpl: opts.fetchImpl });

      const headers: Record<string, string> = {};
      if (rendered.unsubscribeUrl) {
        headers["List-Unsubscribe"] = `<${rendered.unsubscribeUrl}>`;
        headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
      }
      const out: OutgoingEmail = {
        idempotencyKey: m.id,
        from: formatFrom(cfg.fromName, cfg.fromEmail),
        to: m.toEmail,
        replyTo: cfg.replyTo ? cleanHeader(cfg.replyTo) : undefined,
        subject: rendered.subject, html: rendered.html, text: rendered.text,
        headers, tag: m.template, category,
      };
      const res = await choice.provider.send(out);

      if (res.ok) {
        // Real providers get the secret-bearing body scrubbed straight away; the dev outbox keeps it for 24 h so a developer can click the link.
        const scrub = m.sensitive && choice.live;
        await db.emailMessage.update({
          where: { id: m.id },
          data: {
            status: "SENT", provider: choice.provider.name, providerMessageId: res.providerMessageId, sentAt: now, lockedUntil: null, lastError: choice.reason ?? null,
            attempts: m.attempts + 1, subject: rendered.subject,
            html: scrub ? SCRUBBED : rendered.html, text: scrub ? SCRUBBED : rendered.text, scrubbedAt: scrub ? now : null,
            ...(scrub ? { payload: {} } : {}),
          },
        });
        report.sent++;
        continue;
      }
      if (res.suppress) await suppress(db, m.toEmail, res.suppress, res.error);
      if (res.suppress) {
        await db.emailMessage.update({ where: { id: m.id }, data: { status: "SUPPRESSED", lockedUntil: null, lastError: res.error, provider: choice.provider.name, attempts: m.attempts + 1 } });
        report.suppressed++;
      } else if (res.retryable) {
        await failAttempt(db, m, res.error, now, report);
      } else {
        await markDead(db, m.id, m.attempts + 1, res.error, m.sensitive);
        report.dead++;
      }
    } catch (e) {
      if (e instanceof PermanentError) {
        await markDead(db, m.id, m.attempts + 1, e.message, m.sensitive);
        report.dead++;
      } else {
        await failAttempt(db, m, (e as Error).message, now, report);
      }
    }
  }
  await scrubExpiredSensitive(db, now);
  return report;
}

class PermanentError extends Error {}

async function failAttempt(db: PrismaClient, m: Claimed, error: string, now: Date, report: DeliveryReport) {
  const { id, attempts: attemptsBefore } = m;
  const attempts = attemptsBefore + 1;
  if (attempts >= MAX_ATTEMPTS) {
    await markDead(db, id, attempts, error, m.sensitive);
    report.dead++;
    return;
  }
  const next = new Date(now.getTime() + retryDelayMs(attempts, BACKOFF_BASE_MS, BACKOFF_CAP_MS));
  await db.emailMessage.update({ where: { id }, data: { status: "PENDING", attempts, nextAttemptAt: next, lockedUntil: null, lastError: error.slice(0, 500) } });
  report.retried++;
}

async function markDead(db: PrismaClient, id: string, attempts: number, error: string, sensitive: boolean) {
  // Dead messages keep their payload so the owner can requeue them, except secret-bearing ones, which are not worth keeping.
  await db.emailMessage.update({ where: { id }, data: { status: "DEAD", attempts, lockedUntil: null, lastError: error.slice(0, 500), html: null, text: null, ...(sensitive ? { payload: {}, scrubbedAt: new Date() } : {}) } });
}

/** Secret links kept by the dev outbox are removed after 24 hours. Returns how many rows were scrubbed. */
export async function scrubExpiredSensitive(db: PrismaClient, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - SENSITIVE_RETENTION_MS);
  const r = await db.emailMessage.updateMany({
    where: { sensitive: true, scrubbedAt: null, status: { in: ["SENT", "SUPPRESSED"] }, createdAt: { lt: cutoff } },
    data: { html: SCRUBBED, text: SCRUBBED, payload: {}, scrubbedAt: now },
  });
  return r.count;
}

/** Re-queues a DEAD message after the owner fixed the cause. Returns false when it is not dead. */
export async function requeueDead(db: PrismaClient, id: string): Promise<boolean> {
  const r = await db.emailMessage.updateMany({ where: { id, status: "DEAD" }, data: { status: "PENDING", attempts: 0, nextAttemptAt: new Date(), lastError: null } });
  return r.count === 1;
}

