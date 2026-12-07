import type { PrismaClient } from "@prisma/client";
/**
 * How a support reply reaches the customer: by default an outbox email (delivered by the email job).
 * Tests can swap in another notifier with setSupportNotifier.
 */
export interface SupportReplyEmail { ticketNumber: string; to: string; subject: string; body: string }
export interface SupportNotifier { sendReply(email: SupportReplyEmail): Promise<{ queued: boolean }> }

export const noopNotifier: SupportNotifier = { async sendReply() { return { queued: false }; } };

/** Outbox-backed: one transactional email row per reply, written to the same database as the ticket; the email job delivers it. */
export function outboxNotifier(db: PrismaClient): SupportNotifier {
  return {
    async sendReply(m) {
      const { enqueueEmail } = await import("../email/outbox");
      const r = await enqueueEmail(db, { template: "support_reply", eventKey: `${m.ticketNumber}:${crypto.randomUUID()}`, to: m.to, payload: { ticketNumber: m.ticketNumber, subject: m.subject, body: m.body } });
      return { queued: r.queued };
    },
  };
}

let current: SupportNotifier | null = null;
export function setSupportNotifier(n: SupportNotifier | null) { current = n; }
export function getSupportNotifier(db: PrismaClient): SupportNotifier { return current ?? outboxNotifier(db); }
