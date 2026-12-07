import type { EmailProvider, OutgoingEmail, SendResult } from "../types";

/**
 * Postmark adapter, written against https://postmarkapp.com/developer/api/email-api
 * (POST https://api.postmarkapp.com/email, X-Postmark-Server-Token, response {ErrorCode, Message, MessageID}).
 * NOT TESTED AGAINST THE LIVE API: it has only been exercised with a fake fetch. Verify with a Postmark
 * server in test mode before authorising live sending.
 * Postmark has no idempotency header, so a timeout after the provider accepted a message can resend once;
 * the outbox's own lease keeps that window small. Open and link tracking are explicitly turned off.
 * ErrorCode 406 means the recipient is inactive (hard bounce, spam complaint or manual suppression on Postmark's side).
 */
export class PostmarkProvider implements EmailProvider {
  readonly name = "postmark" as const;
  constructor(private readonly serverToken: string, private readonly fetchImpl: typeof fetch, private readonly baseUrl = "https://api.postmarkapp.com") {}

  async send(msg: OutgoingEmail): Promise<SendResult> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/email`, {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json", "X-Postmark-Server-Token": this.serverToken },
        body: JSON.stringify({
          From: msg.from,
          To: msg.to,
          Subject: msg.subject,
          HtmlBody: msg.html,
          TextBody: msg.text,
          ...(msg.replyTo ? { ReplyTo: msg.replyTo } : {}),
          Headers: Object.entries(msg.headers).map(([Name, Value]) => ({ Name, Value })),
          Tag: msg.tag.slice(0, 1000),
          TrackOpens: false,
          TrackLinks: "None",
          MessageStream: msg.category === "NOTIFICATION" ? "broadcast" : "outbound",
        }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      return { ok: false, retryable: true, error: `network: ${(e as Error).message}` };
    }
    const body = (await res.json().catch(() => ({}))) as { ErrorCode?: number; Message?: string; MessageID?: string };
    if (res.ok && body.ErrorCode === 0 && body.MessageID) return { ok: true, providerMessageId: body.MessageID };
    const error = `postmark ${res.status} code ${body.ErrorCode ?? "?"}: ${body.Message ?? "no message"}`.slice(0, 500);
    if (body.ErrorCode === 406) return { ok: false, retryable: false, error, suppress: "HARD_BOUNCE" };
    return { ok: false, retryable: res.status === 429 || res.status >= 500, error };
  }
}
