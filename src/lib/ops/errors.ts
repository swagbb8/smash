import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { db } from "../db";
import { logger, redact, redactString } from "./logger";

// Error capture hook. captureError never throws: a failing error reporter must not take a request down.
// Errors are logged as JSON, stored (de-duplicated by fingerprint) for the admin alert page, and, only if
// ERROR_WEBHOOK_URL is set to an https URL (Slack, Discord, ntfy, healthchecks...), sent as a short message.

const NOTIFY_EVERY_MS = 30 * 60_000;
const MAX_MESSAGE = 1000;
const MAX_STACK = 4000;

export interface CaptureContext { source: string; [key: string]: unknown }

export function fingerprintOf(source: string, name: string, message: string, stack?: string): string {
  const frame = (stack ?? "").split("\n").find((l) => l.trim().startsWith("at ")) ?? "";
  const normal = message.replace(/\b[0-9a-f]{8,}\b/gi, "#").replace(/\d+/g, "#");
  return createHash("sha256").update([source, name, normal, frame.trim()].join("|")).digest("hex").slice(0, 32);
}

export function webhookUrl(env: Record<string, string | undefined> = process.env): string | null {
  const u = env.ERROR_WEBHOOK_URL;
  if (!u) return null;
  try { return new URL(u).protocol === "https:" ? u : null; } catch { return null; }
}

export async function captureError(err: unknown, ctx: CaptureContext, client: PrismaClient = db, fetchImpl: typeof fetch = fetch): Promise<void> {
  try {
    const e = err instanceof Error ? err : new Error(typeof err === "string" ? err : "non-error thrown");
    const message = redactString(e.message).slice(0, MAX_MESSAGE);
    const stack = e.stack ? redactString(e.stack).slice(0, MAX_STACK) : null;
    const { source, ...rest } = ctx;
    logger.error(message, { source, errorName: e.name, stack: stack ?? undefined, ...rest });
    const fingerprint = fingerprintOf(source, e.name, message, stack ?? undefined);
    const now = new Date();
    const row = await client.errorEvent.upsert({
      where: { fingerprint },
      create: { fingerprint, source, name: e.name, message, stack, context: redact(rest) as object, firstSeenAt: now, lastSeenAt: now },
      // A recurring error re-opens itself if it had been marked resolved.
      update: { count: { increment: 1 }, lastSeenAt: now, resolvedAt: null, message, stack },
    });
    const url = webhookUrl();
    if (url && (!row.notifiedAt || now.getTime() - row.notifiedAt.getTime() > NOTIFY_EVERY_MS)) {
      const text = `[${process.env.SERVICE_NAME ?? "smash"}] ${source}: ${e.name}: ${message.slice(0, 300)} (seen ${row.count}x)`;
      await fetchImpl(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, content: text }), signal: AbortSignal.timeout(3000) });
      await client.errorEvent.update({ where: { id: row.id }, data: { notifiedAt: now } });
    }
  } catch (inner) {
    // Last resort: the original error is already on stderr via the logger above, or the logger itself failed.
    try { process.stderr.write(JSON.stringify({ level: "error", msg: "captureError failed", reason: (inner as Error).message }) + "\n"); } catch { /* nothing left to do */ }
  }
}

export async function resolveError(client: PrismaClient, id: string) {
  await client.errorEvent.update({ where: { id }, data: { resolvedAt: new Date() } });
}
