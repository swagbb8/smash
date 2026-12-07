import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { sha256Hex } from "./compare";

/**
 * Failure counters with a lockout window, kept in the database so every server instance shares them.
 * A key is locked for lockMs once it reaches max failures inside windowMs.
 */
export const THROTTLE_RULES = {
  "customer-email": { max: 5, windowMs: 15 * 60_000, lockMs: 15 * 60_000 },
  "customer-ip": { max: 30, windowMs: 15 * 60_000, lockMs: 15 * 60_000 },
  "signup-ip": { max: 10, windowMs: 60 * 60_000, lockMs: 60 * 60_000 },
  "admin-ip": { max: 5, windowMs: 15 * 60_000, lockMs: 15 * 60_000 },
  "track-ip": { max: 30, windowMs: 15 * 60_000, lockMs: 15 * 60_000 },
  // Contact form: every submission counts, not only failures.
  "contact-ip": { max: 5, windowMs: 60 * 60_000, lockMs: 60 * 60_000 },
  "contact-email": { max: 3, windowMs: 60 * 60_000, lockMs: 60 * 60_000 },
  // Email flows count every request (not only failures): each request can cost one outgoing email.
  "reset-email": { max: 3, windowMs: 60 * 60_000, lockMs: 60 * 60_000 },
  "reset-ip": { max: 10, windowMs: 60 * 60_000, lockMs: 60 * 60_000 },
  "verify-email": { max: 3, windowMs: 60 * 60_000, lockMs: 60 * 60_000 },
  "token-ip": { max: 20, windowMs: 15 * 60_000, lockMs: 15 * 60_000 }, // wrong reset/verify tokens per client
} as const;

export type ThrottleScope = keyof typeof THROTTLE_RULES;

const keyOf = (raw: string) => sha256Hex(raw.trim().toLowerCase());

/** Returns when the lock ends if this key is currently locked, otherwise null. Read-only. */
export async function lockedUntil(db: PrismaClient, scope: ThrottleScope, raw: string, now = new Date()): Promise<Date | null> {
  const row = await db.authThrottle.findUnique({ where: { scope_key: { scope, key: keyOf(raw) } } });
  return row?.lockedUntil && row.lockedUntil > now ? row.lockedUntil : null;
}

/**
 * Counts one failure. The whole update is a single statement, so parallel guesses cannot race past the
 * limit: every failure is counted, and the lock is set in the same write that reaches the limit.
 */
export async function countFailure(db: PrismaClient, scope: ThrottleScope, raw: string, now = new Date()): Promise<void> {
  const rule = THROTTLE_RULES[scope];
  const key = keyOf(raw);
  const windowFloor = new Date(now.getTime() - rule.windowMs);
  const lockUntil = new Date(now.getTime() + rule.lockMs);
  await db.$executeRaw`
    INSERT INTO "AuthThrottle" ("id", "scope", "key", "failures", "windowStart", "lockedUntil", "updatedAt")
    VALUES (${randomUUID()}, ${scope}, ${key}, 1, ${now}, NULL, ${now})
    ON CONFLICT ("scope", "key") DO UPDATE SET
      "failures" = CASE WHEN "AuthThrottle"."windowStart" < ${windowFloor} THEN 1 ELSE "AuthThrottle"."failures" + 1 END,
      "windowStart" = CASE WHEN "AuthThrottle"."windowStart" < ${windowFloor} THEN ${now} ELSE "AuthThrottle"."windowStart" END,
      "lockedUntil" = CASE
        WHEN (CASE WHEN "AuthThrottle"."windowStart" < ${windowFloor} THEN 1 ELSE "AuthThrottle"."failures" + 1 END) >= ${rule.max}
        THEN ${lockUntil}
        ELSE "AuthThrottle"."lockedUntil" END,
      "updatedAt" = ${now}`;
}

/** Clears the counter after a successful sign-in, so ordinary use is not penalised. */
export async function clearFailures(db: PrismaClient, scope: ThrottleScope, raw: string): Promise<void> {
  await db.authThrottle.deleteMany({ where: { scope, key: keyOf(raw) } });
}
