import { randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { normaliseEmail } from "../accounts/service";
import { countFailure, lockedUntil } from "../security/throttle";
import { getSupportNotifier, type SupportNotifier } from "./notifier";

export const TICKET_STATUSES = ["OPEN", "PENDING", "RESOLVED", "CLOSED"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const LIMITS = { name: 80, email: 254, subject: 120, message: 4000, order: 40 } as const;
const ORDER_NUMBER = /^SM-\d{8}-[0-9A-F]{6}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Removes control characters (keeps newlines and tabs in bodies) and trims. */
export function clean(text: unknown, max: number, keepNewlines = false): string {
  const s = typeof text === "string" ? text : "";
  const stripped = s.replace(keepNewlines ? /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g : /[\u0000-\u001F\u007F]/g, "");
  return stripped.trim().slice(0, max);
}

export function newTicketNumber(): string {
  const d = new Date();
  return `TCK-${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}-${randomBytes(3).toString("hex").toUpperCase()}`;
}

export type ContactResult = { ok: true; number: string | null } | { ok: false; error: string; throttled?: boolean };

/**
 * Public contact form. Throttled per client IP and per email (every submission counts). A filled honeypot field
 * is answered exactly like a success and stores nothing. The reply never reveals whether an order number
 * exists: the ticket links to the order only when the number AND the email both match.
 */
export async function submitContact(
  db: PrismaClient,
  input: { name?: unknown; email?: unknown; subject?: unknown; message?: unknown; orderNumber?: unknown; website?: unknown; ip: string | null },
): Promise<ContactResult> {
  if (typeof input.website === "string" && input.website.trim() !== "") return { ok: true, number: null }; // honeypot
  const email = normaliseEmail(clean(input.email, LIMITS.email));
  const subject = clean(input.subject, LIMITS.subject);
  const message = clean(input.message, LIMITS.message, true);
  if (!EMAIL.test(email)) return { ok: false, error: "Enter a valid email address." };
  if (subject.length < 3) return { ok: false, error: "Add a short subject." };
  if (message.length < 10) return { ok: false, error: "Tell us a little more so we can help (at least 10 characters)." };
  // Without a trusted client IP the per-IP limit is skipped (one shared bucket would block everyone); the per-email limit still applies.
  const ip = input.ip;
  if ((ip && (await lockedUntil(db, "contact-ip", ip))) || (await lockedUntil(db, "contact-email", email))) {
    return { ok: false, error: "You have sent several messages recently. Please wait a while before sending another.", throttled: true };
  }
  if (ip) await countFailure(db, "contact-ip", ip);
  await countFailure(db, "contact-email", email);

  let orderId: string | null = null;
  const orderNumber = clean(input.orderNumber, LIMITS.order).toUpperCase();
  if (ORDER_NUMBER.test(orderNumber)) {
    const o = await db.order.findFirst({ where: { number: orderNumber, email: { equals: email, mode: "insensitive" } }, select: { id: true } });
    orderId = o?.id ?? null;
  }
  const number = newTicketNumber();
  await db.supportTicket.create({
    data: {
      number, email, name: clean(input.name, LIMITS.name), subject, orderId,
      messages: { create: { direction: "INBOUND", author: clean(input.name, LIMITS.name) || email, body: message } },
    },
  });
  return { ok: true, number };
}

export async function listTickets(db: PrismaClient, filter: { status?: string; assignee?: string } = {}) {
  return db.supportTicket.findMany({
    where: {
      ...(filter.status && (TICKET_STATUSES as readonly string[]).includes(filter.status) ? { status: filter.status } : {}),
      ...(filter.assignee ? { assignee: filter.assignee } : {}),
    },
    orderBy: { lastMessageAt: "desc" },
    take: 200,
    include: { order: { select: { number: true } }, _count: { select: { messages: true } } },
  });
}

export async function setTicketStatus(db: PrismaClient, id: string, status: string): Promise<boolean> {
  if (!(TICKET_STATUSES as readonly string[]).includes(status)) return false;
  const n = await db.supportTicket.updateMany({ where: { id }, data: { status } });
  return n.count === 1;
}

export async function assignTicket(db: PrismaClient, id: string, assignee: string): Promise<boolean> {
  const n = await db.supportTicket.updateMany({ where: { id }, data: { assignee: clean(assignee, 60) || null } });
  return n.count === 1;
}

export async function addNote(db: PrismaClient, id: string, body: string, author = "owner"): Promise<boolean> {
  const text = clean(body, LIMITS.message, true);
  if (!text) return false;
  await db.supportMessage.create({ data: { ticketId: id, direction: "NOTE", author, body: text } });
  return true;
}

/**
 * Records a reply and hands it to the notifier. The reply is stored whether or not an email could be queued;
 * `delivery` says which happened. A reply moves an open ticket to PENDING (waiting on the customer).
 */
export async function replyToTicket(db: PrismaClient, id: string, body: string, author = "support", notifier: SupportNotifier = getSupportNotifier(db)): Promise<{ ok: true; delivery: "QUEUED" | "NOT_SENT" } | { ok: false; error: string }> {
  const text = clean(body, LIMITS.message, true);
  if (!text) return { ok: false, error: "Write a reply first." };
  const ticket = await db.supportTicket.findUnique({ where: { id } });
  if (!ticket) return { ok: false, error: "Ticket not found." };
  let queued = false;
  try {
    queued = (await notifier.sendReply({ ticketNumber: ticket.number, to: ticket.email, subject: `Re: ${ticket.subject}`, body: text })).queued;
  } catch {
    queued = false;
  }
  const delivery = queued ? "QUEUED" : "NOT_SENT";
  await db.$transaction([
    db.supportMessage.create({ data: { ticketId: id, direction: "OUTBOUND", author, body: text, delivery } }),
    db.supportTicket.update({ where: { id }, data: { lastMessageAt: new Date(), ...(ticket.status === "OPEN" ? { status: "PENDING" } : {}) } }),
  ]);
  return { ok: true, delivery };
}
