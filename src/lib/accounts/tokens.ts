import { randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { enqueueEmail } from "../email/outbox";
import { normaliseAddress } from "../email/addr";
import { sha256Hex } from "../security/compare";
import { clearFailures, countFailure, lockedUntil } from "../security/throttle";
import { hashPassword, passwordProblem } from "./password";

export type TokenPurpose = "PASSWORD_RESET" | "EMAIL_VERIFY";
export const RESET_TTL_MS = 60 * 60_000;
export const VERIFY_TTL_MS = 48 * 3_600_000;
export const INVALID_LINK = "This link is invalid or has expired. Request a new one.";
export const TOO_MANY = "Too many attempts. Wait a while and try again.";
/** Shown after every reset request, whether or not the address has an account. */
export const RESET_REQUESTED = "If that email has an account, we sent a link to reset the password. It works once and expires in 1 hour.";

interface Ctx { ip?: string | null; now?: Date }

/** New random 256-bit token. Only its SHA-256 is stored; earlier unused tokens for the same purpose stop working. */
async function issueToken(db: PrismaClient, purpose: TokenPurpose, customer: { id: string; email: string }, ttlMs: number, now: Date) {
  const raw = randomBytes(32).toString("base64url");
  const row = await db.$transaction(async (tx) => {
    await tx.authToken.updateMany({ where: { customerId: customer.id, purpose, usedAt: null }, data: { usedAt: now } });
    return tx.authToken.create({ data: { purpose, tokenHash: sha256Hex(raw), customerId: customer.id, email: customer.email, expiresAt: new Date(now.getTime() + ttlMs) } });
  });
  return { raw, id: row.id };
}

/**
 * Starts a password reset. The answer never depends on whether the address has an account, and the work
 * done is the same shape either way: throttle counters move for every request, and a known address gets a
 * queued email (an INSERT, never an inline send). Limits: 3 per hour per address, 10 per hour per client.
 */
export async function requestPasswordReset(db: PrismaClient, emailRaw: string, ctx: Ctx = {}): Promise<{ ok: true; message: string }> {
  const now = ctx.now ?? new Date();
  const email = normaliseAddress(emailRaw);
  const generic = { ok: true as const, message: RESET_REQUESTED };
  if (!email || email.length < 3) return generic;
  const blocked = (await lockedUntil(db, "reset-email", email, now)) || (ctx.ip ? await lockedUntil(db, "reset-ip", ctx.ip, now) : null);
  await countFailure(db, "reset-email", email, now);
  if (ctx.ip) await countFailure(db, "reset-ip", ctx.ip, now);
  if (blocked) return generic;
  const customer = await db.customer.findUnique({ where: { email }, select: { id: true, email: true, name: true } });
  if (!customer) return generic;
  const t = await issueToken(db, "PASSWORD_RESET", customer, RESET_TTL_MS, now);
  await enqueueEmail(db, { template: "password_reset", eventKey: t.id, to: customer.email, payload: { token: t.raw, name: customer.name ?? "", hours: 1 } });
  return generic;
}

/** Atomically spends a token: exactly one caller can flip usedAt from null, so a link works once even under parallel clicks. */
async function consume(db: PrismaClient, purpose: TokenPurpose, raw: string, now: Date) {
  const hash = sha256Hex(raw);
  return db.$transaction(async (tx) => {
    const n = await tx.authToken.updateMany({ where: { tokenHash: hash, purpose, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
    if (n.count !== 1) return null;
    return tx.authToken.findUniqueOrThrow({ where: { tokenHash: hash } });
  });
}

/**
 * Sets a new password from a reset link. The password is checked BEFORE the token is spent, so a too-short
 * password does not burn the link. Success signs out every session and queues a "your password changed" notice.
 */
export async function resetPassword(db: PrismaClient, rawToken: string, newPassword: string, ctx: Ctx = {}): Promise<{ ok: true } | { ok: false; error: string }> {
  const now = ctx.now ?? new Date();
  if (ctx.ip && (await lockedUntil(db, "token-ip", ctx.ip, now))) return { ok: false, error: TOO_MANY };
  const problem = passwordProblem(newPassword);
  if (problem) return { ok: false, error: problem };
  const passwordHash = await hashPassword(newPassword);
  const t = rawToken ? await consume(db, "PASSWORD_RESET", rawToken, now) : null;
  if (!t) {
    if (ctx.ip) await countFailure(db, "token-ip", ctx.ip, now);
    return { ok: false, error: INVALID_LINK };
  }
  await db.$transaction(async (tx) => {
    const before = await tx.customer.findUniqueOrThrow({ where: { id: t.customerId }, select: { emailVerifiedAt: true } });
    // Receiving the reset email proves control of the address, so an unverified account becomes verified.
    const c = await tx.customer.update({ where: { id: t.customerId }, data: { passwordHash, emailVerifiedAt: before.emailVerifiedAt ?? now } });
    await tx.customerSession.deleteMany({ where: { customerId: c.id } });
    await tx.authToken.updateMany({ where: { customerId: c.id, purpose: "PASSWORD_RESET", usedAt: null }, data: { usedAt: now } });
    await enqueueEmail(tx, { template: "password_changed", eventKey: t.id, to: c.email, payload: { customerId: c.id } });
  });
  // A successful reset also lifts any sign-in lockout the attacker or the forgetful owner caused.
  await clearFailures(db, "customer-email", t.email);
  return { ok: true };
}

/** Sends (or re-sends) the verification link. Unknown or already-verified customers are a quiet no-op. Limit: 3 per hour per address. */
export async function requestEmailVerification(db: PrismaClient, customerId: string, ctx: Ctx = {}): Promise<{ ok: true; sent: boolean }> {
  const now = ctx.now ?? new Date();
  const c = await db.customer.findUnique({ where: { id: customerId }, select: { id: true, email: true, name: true, emailVerifiedAt: true } });
  if (!c || c.emailVerifiedAt) return { ok: true, sent: false };
  const blocked = await lockedUntil(db, "verify-email", c.email, now);
  await countFailure(db, "verify-email", c.email, now);
  if (blocked) return { ok: true, sent: false };
  const t = await issueToken(db, "EMAIL_VERIFY", c, VERIFY_TTL_MS, now);
  await enqueueEmail(db, { template: "email_verification", eventKey: t.id, to: c.email, payload: { token: t.raw, name: c.name ?? "", hours: 48 } });
  return { ok: true, sent: true };
}

export async function verifyEmail(db: PrismaClient, rawToken: string, ctx: Ctx = {}): Promise<{ ok: true } | { ok: false; error: string }> {
  const now = ctx.now ?? new Date();
  if (ctx.ip && (await lockedUntil(db, "token-ip", ctx.ip, now))) return { ok: false, error: TOO_MANY };
  const t = rawToken ? await consume(db, "EMAIL_VERIFY", rawToken, now) : null;
  if (!t) {
    if (ctx.ip) await countFailure(db, "token-ip", ctx.ip, now);
    return { ok: false, error: INVALID_LINK };
  }
  // The link only proves the address it was sent to. If the account's address has changed since, it proves nothing.
  await db.customer.updateMany({ where: { id: t.customerId, email: t.email, emailVerifiedAt: null }, data: { emailVerifiedAt: now } });
  return { ok: true };
}

/** Housekeeping: spent and expired tokens older than a week are deleted. */
export async function pruneAuthTokens(db: PrismaClient, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - 7 * 86_400_000);
  return (await db.authToken.deleteMany({ where: { OR: [{ usedAt: { lt: cutoff } }, { expiresAt: { lt: cutoff } }] } })).count;
}
