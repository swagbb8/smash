import { createHmac } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { safeEqual } from "../security/compare";
import { suppress } from "./suppression";

/**
 * Bounce and complaint webhooks. Both parsers are written from the providers' public docs and are
 * NOT TESTED against live events (only against fixtures shaped like the documented payloads).
 */

/** Resend signs webhooks with Svix: HMAC-SHA256 over `${svix-id}.${svix-timestamp}.${body}`, key = base64 part of "whsec_...". */
export function verifyResendSignature(secret: string, headers: { id: string | null; timestamp: string | null; signature: string | null }, body: string, nowMs = Date.now()): boolean {
  if (!headers.id || !headers.timestamp || !headers.signature) return false;
  const ts = Number(headers.timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowMs / 1000 - ts) > 300) return false; // replay window 5 minutes
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key).update(`${headers.id}.${headers.timestamp}.${body}`).digest("base64");
  return headers.signature.split(" ").some((part) => {
    const [v, sig] = part.split(",");
    return v === "v1" && !!sig && safeEqual(sig, expected);
  });
}

/** Postmark has no signature; the webhook URL is configured with HTTP basic auth and we compare it. Secret format: "user:password". */
export function verifyPostmarkBasicAuth(secret: string, authorization: string | null): boolean {
  if (!authorization?.startsWith("Basic ")) return false;
  return safeEqual(Buffer.from(authorization.slice(6), "base64").toString("utf8"), secret);
}

export interface BounceEvent { email: string; reason: "HARD_BOUNCE" | "COMPLAINT"; detail: string }

export function parseResendEvent(body: unknown): BounceEvent | null {
  const e = body as { type?: string; data?: { to?: string[] | string; bounce?: { type?: string; message?: string } } };
  const to = Array.isArray(e?.data?.to) ? e.data!.to[0] : e?.data?.to;
  if (!to) return null;
  if (e.type === "email.complained") return { email: to, reason: "COMPLAINT", detail: "spam complaint (resend)" };
  // Only permanent bounces suppress; temporary ones (full mailbox) are the provider's retry business.
  if (e.type === "email.bounced" && (!e.data?.bounce?.type || /perm/i.test(e.data.bounce.type))) return { email: to, reason: "HARD_BOUNCE", detail: (e.data?.bounce?.message ?? "permanent bounce (resend)").slice(0, 300) };
  return null;
}

export function parsePostmarkEvent(body: unknown): BounceEvent | null {
  const e = body as { RecordType?: string; Type?: string; Email?: string; Recipient?: string; Description?: string };
  const email = e?.Email ?? e?.Recipient;
  if (!email) return null;
  if (e.RecordType === "SpamComplaint") return { email, reason: "COMPLAINT", detail: "spam complaint (postmark)" };
  if (e.RecordType === "Bounce" && (e.Type === "HardBounce" || e.Type === "BadEmailAddress" || e.Type === "SpamNotification" || e.Type === "ManuallyDeactivated"))
    return { email, reason: "HARD_BOUNCE", detail: `${e.Type}: ${(e.Description ?? "").slice(0, 200)}` };
  return null;
}

export async function applyBounceEvent(db: PrismaClient, ev: BounceEvent | null): Promise<boolean> {
  if (!ev) return false;
  await suppress(db, ev.email, ev.reason, ev.detail);
  return true;
}
