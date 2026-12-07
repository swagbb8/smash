export type EmailCategory = "TRANSACTIONAL" | "NOTIFICATION" | "ADMIN";
export type EmailStatus = "PENDING" | "SENDING" | "SENT" | "SUPPRESSED" | "DEAD";
export type ProviderName = "dev-outbox" | "resend" | "postmark";
export const PROVIDER_NAMES: readonly ProviderName[] = ["dev-outbox", "resend", "postmark"];

/** What a provider receives. Bodies are already rendered; the provider only transports. */
export interface OutgoingEmail {
  /** Our outbox id. Providers that support idempotency keys use it, so a retry after a timeout cannot double-send. */
  idempotencyKey: string;
  from: string; // "Name <addr@domain>" or a bare address
  to: string;
  replyTo?: string;
  subject: string;
  html: string;
  text: string;
  /** Extra headers (List-Unsubscribe etc.). */
  headers: Record<string, string>;
  /** Short ASCII label for provider-side filtering, e.g. the template name. */
  tag: string;
  category: EmailCategory;
}

export type SendResult =
  | { ok: true; providerMessageId: string }
  /** retryable: transient (network, 429, 5xx). Not retryable: the provider refused this message. */
  | { ok: false; retryable: boolean; error: string; /** provider says the recipient must not be mailed again */ suppress?: "HARD_BOUNCE" | "COMPLAINT" };

export interface EmailProvider {
  readonly name: ProviderName;
  send(msg: OutgoingEmail): Promise<SendResult>;
}
