/**
 * How a support reply reaches the customer. The notifications worker will register an outbox-backed
 * implementation; until then replies are recorded on the ticket and marked NOT_SENT.
 */
export interface SupportReplyEmail { ticketNumber: string; to: string; subject: string; body: string }
export interface SupportNotifier { sendReply(email: SupportReplyEmail): Promise<{ queued: boolean }> }

export const noopNotifier: SupportNotifier = { async sendReply() { return { queued: false }; } };

let current: SupportNotifier = noopNotifier;
export function setSupportNotifier(n: SupportNotifier) { current = n; }
export function getSupportNotifier(): SupportNotifier { return current; }
