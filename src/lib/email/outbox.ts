import type { Prisma, PrismaClient } from "@prisma/client";
import { normaliseAddress, isValidAddress } from "./addr";
import { TEMPLATES, type TemplateName } from "./templates";

type Db = PrismaClient | Prisma.TransactionClient;

export interface EnqueueInput {
  template: TemplateName;
  /** Identifies the business event (order id, refund id...). Same template + event + recipient = one email, ever. */
  eventKey: string;
  to: string;
  payload?: Record<string, unknown>;
  forceDevOutbox?: boolean;
  /** Earliest send time; defaults to now. */
  notBefore?: Date;
}

export type EnqueueResult = { queued: true; id: string } | { queued: false; reason: "duplicate" | "invalid-address" };

/**
 * Writes one outbox row. This is the only thing the request path does: a single INSERT, no rendering,
 * no network. Safe to call inside a transaction. A repeat of the same event returns queued:false
 * (INSERT ... ON CONFLICT DO NOTHING), so replayed webhooks and retried jobs never duplicate mail.
 */
export async function enqueueEmail(db: Db, input: EnqueueInput): Promise<EnqueueResult> {
  const def = TEMPLATES[input.template];
  if (!def) throw new Error(`unknown email template ${input.template}`);
  const to = normaliseAddress(input.to);
  if (!isValidAddress(to)) return { queued: false, reason: "invalid-address" };
  const rows = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO "EmailMessage" ("id","template","category","eventKey","toEmail","payload","sensitive","forceDevOutbox","nextAttemptAt","updatedAt")
    VALUES (${`em_${crypto.randomUUID()}`}, ${input.template}, ${def.category}, ${input.eventKey.slice(0, 200)}, ${to},
            ${JSON.stringify(input.payload ?? {})}::jsonb, ${!!def.sensitive}, ${!!input.forceDevOutbox}, ${input.notBefore ?? new Date()}, NOW())
    ON CONFLICT ("template","eventKey","toEmail") DO NOTHING
    RETURNING "id"`;
  return rows[0] ? { queued: true, id: rows[0].id } : { queued: false, reason: "duplicate" };
}

/** Never throws into the caller's path: a failed enqueue is logged and swallowed. Use for best-effort hooks after a commit. */
export async function enqueueSafely(db: Db, input: EnqueueInput): Promise<EnqueueResult | null> {
  try {
    return await enqueueEmail(db, input);
  } catch (e) {
    console.error(`email enqueue failed (${input.template}):`, (e as Error).message);
    return null;
  }
}
