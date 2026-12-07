import type { EmailProvider, OutgoingEmail, SendResult } from "../types";

/**
 * Resend adapter, written against https://resend.com/docs/api-reference/emails/send-email
 * (POST https://api.resend.com/emails, Bearer auth, Idempotency-Key header, response {"id": "..."}).
 * NOT TESTED AGAINST THE LIVE API: it has only been exercised with a fake fetch. Verify with a Resend
 * test key and your own address before authorising live sending.
 * Open/click tracking is a per-domain setting in the Resend dashboard (leave it off); this request cannot disable it.
 */
export class ResendProvider implements EmailProvider {
  readonly name = "resend" as const;
  constructor(private readonly apiKey: string, private readonly fetchImpl: typeof fetch, private readonly baseUrl = "https://api.resend.com") {}

  async send(msg: OutgoingEmail): Promise<SendResult> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/emails`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": msg.idempotencyKey.slice(0, 256),
        },
        body: JSON.stringify({
          from: msg.from,
          to: [msg.to],
          subject: msg.subject,
          html: msg.html,
          text: msg.text,
          ...(msg.replyTo ? { reply_to: msg.replyTo } : {}),
          headers: msg.headers,
          tags: [{ name: "template", value: msg.tag.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 256) }],
        }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      return { ok: false, retryable: true, error: `network: ${(e as Error).message}` };
    }
    const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string; name?: string };
    if (res.ok && body.id) return { ok: true, providerMessageId: body.id };
    const error = `resend ${res.status}${body.name ? ` ${body.name}` : ""}: ${body.message ?? "no message"}`.slice(0, 500);
    // 429 and 5xx are transient. 409 (idempotency key in flight) is retried later too. Other 4xx mean this message is refused.
    return { ok: false, retryable: res.status === 429 || res.status === 409 || res.status >= 500, error };
  }
}
