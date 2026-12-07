import type { EmailProvider, OutgoingEmail, SendResult } from "../types";

/**
 * The default provider. It sends nothing: the rendered message already sits in the EmailMessage row,
 * which the admin outbox page shows. Safe to run anywhere, including tests and production before a
 * real provider is authorised.
 */
export class DevOutboxProvider implements EmailProvider {
  readonly name = "dev-outbox" as const;
  async send(msg: OutgoingEmail): Promise<SendResult> {
    return { ok: true, providerMessageId: `dev-${msg.idempotencyKey}` };
  }
}
