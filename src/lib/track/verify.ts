import type { PrismaClient } from "@prisma/client";
import { normaliseEmail } from "../accounts/service";
import { countFailure, lockedUntil } from "../security/throttle";

const NUMBER = /^SM-\d{8}-[0-9A-F]{6}$/;

export type VerifiedOrder = { ok: true; orderId: string } | { ok: false; reason: "invalid" | "not-found" | "throttled" };

/**
 * Proves the caller knows both the order number and the order email, with the same per-IP failure
 * throttle as the track page. The reason never says which of the two was wrong.
 */
export async function verifyOrderAccess(db: PrismaClient, input: { number: string; email: string; ip: string | null }): Promise<VerifiedOrder> {
  const number = input.number.trim().toUpperCase();
  const email = normaliseEmail(input.email);
  if (!NUMBER.test(number) || !email.includes("@")) return { ok: false, reason: "invalid" };
  if (input.ip && (await lockedUntil(db, "track-ip", input.ip))) return { ok: false, reason: "throttled" };
  const order = await db.order.findFirst({ where: { number, email: { equals: email, mode: "insensitive" } }, select: { id: true } });
  if (!order) {
    if (input.ip) await countFailure(db, "track-ip", input.ip);
    return { ok: false, reason: "not-found" };
  }
  return { ok: true, orderId: order.id };
}
