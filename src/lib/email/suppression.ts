import { createHmac } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { safeEqual } from "../security/compare";
import { normaliseAddress } from "./addr";
import type { EmailCategory } from "./types";

export type SuppressionReason = "HARD_BOUNCE" | "COMPLAINT" | "UNSUBSCRIBE" | "MANUAL";

export async function suppress(db: PrismaClient, emailRaw: string, reason: SuppressionReason, detail?: string): Promise<void> {
  const email = normaliseAddress(emailRaw);
  // A stronger reason is never downgraded: an unsubscribe must not overwrite a hard bounce.
  const existing = await db.emailSuppression.findUnique({ where: { email } });
  if (existing && existing.reason !== "UNSUBSCRIBE") return;
  await db.emailSuppression.upsert({
    where: { email },
    update: reason === "UNSUBSCRIBE" ? {} : { reason, detail: detail?.slice(0, 500) ?? null },
    create: { email, reason, detail: detail?.slice(0, 500) ?? null },
  });
}

export async function removeSuppression(db: PrismaClient, emailRaw: string): Promise<void> {
  await db.emailSuppression.deleteMany({ where: { email: normaliseAddress(emailRaw) } });
}

/**
 * Non-transactional mail is blocked by any suppression row. Transactional and admin mail ignore a plain
 * unsubscribe (the customer still needs receipts and password resets) but are blocked by bounces,
 * complaints and manual suppressions, because sending to those addresses harms the sender's reputation.
 */
export async function isSuppressed(db: PrismaClient, emailRaw: string, category: EmailCategory): Promise<SuppressionReason | null> {
  const row = await db.emailSuppression.findUnique({ where: { email: normaliseAddress(emailRaw) } });
  if (!row) return null;
  if (row.reason === "UNSUBSCRIBE" && category !== "NOTIFICATION") return null;
  return row.reason as SuppressionReason;
}

// ---- Unsubscribe links: stateless HMAC of the address, so no token table and no expiry to manage ----

function key(): string {
  const k = process.env.SECRETS_KEY || process.env.CRON_SECRET || "";
  if (!k) throw new Error("SECRETS_KEY (or CRON_SECRET) is required to sign unsubscribe links");
  return k;
}
export function unsubscribeToken(emailRaw: string): string {
  return createHmac("sha256", key()).update(`unsubscribe:${normaliseAddress(emailRaw)}`).digest("base64url");
}
export function verifyUnsubscribeToken(emailRaw: string, token: string): boolean {
  try { return safeEqual(unsubscribeToken(emailRaw), token); } catch { return false; }
}
export function unsubscribeUrl(siteUrl: string, emailRaw: string): string {
  const e = normaliseAddress(emailRaw);
  return `${siteUrl}/unsubscribe?e=${encodeURIComponent(e)}&t=${unsubscribeToken(e)}`;
}
