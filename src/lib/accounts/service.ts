import type { PrismaClient } from "@prisma/client";
import { hashPassword, passwordProblem, verifyPassword } from "./password";
import { clearFailures, countFailure, lockedUntil } from "../security/throttle";
import { queueWelcome } from "../email/events";
import { requestEmailVerification } from "./tokens";

export type AccountResult = { ok: true; customerId: string } | { ok: false; error: string };
export interface RequestContext { ip?: string | null }

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
export const normaliseEmail = (e: string) => e.trim().toLowerCase().slice(0, 254);

/** One wording for every failed sign-in, so unknown emails, wrong passwords and password-less records look the same. */
export const BAD_CREDENTIALS = "Email or password is incorrect.";
export const THROTTLED = "Too many attempts. Wait 15 minutes and try again.";
/** Same wording whether or not the email already has an account, so sign-up does not confirm who is registered. */
export const SIGNUP_REFUSED = "We couldn't create an account with that email. If you already have one, sign in instead.";

export async function signUp(db: PrismaClient, input: { email: string; password: string; name?: string }, ctx: RequestContext = {}): Promise<AccountResult> {
  const email = normaliseEmail(input.email);
  if (!EMAIL.test(email)) return { ok: false, error: "Enter a valid email address." };
  const problem = passwordProblem(input.password);
  if (problem) return { ok: false, error: problem };
  if (ctx.ip && (await lockedUntil(db, "signup-ip", ctx.ip))) return { ok: false, error: THROTTLED };
  // Hash before deciding, so an existing account costs the same time as a new one.
  const passwordHash = await hashPassword(input.password);
  const existing = await db.customer.findUnique({ where: { email } });
  if (existing) {
    // Existing records are never changed here. Anyone can type an email address, so setting a password on
    // someone else's record would be an account takeover. Only a verified-email flow could allow that.
    if (ctx.ip) await countFailure(db, "signup-ip", ctx.ip);
    return { ok: false, error: SIGNUP_REFUSED };
  }
  const c = await db.customer.create({ data: { email, passwordHash, name: input.name?.trim().slice(0, 80) || null } });
  // Welcome and verification emails are queued, never sent here. A queueing problem must not fail sign-up.
  try {
    await queueWelcome(db, { customerId: c.id, email: c.email });
    await requestEmailVerification(db, c.id);
  } catch (e) {
    console.error("sign-up emails not queued:", (e as Error).message);
  }
  return { ok: true, customerId: c.id };
}

/**
 * Failures are counted per email (for every address, known or not, so lockouts do not reveal who has an account)
 * and per client IP when a trusted IP is known.
 */
export async function signIn(db: PrismaClient, input: { email: string; password: string }, ctx: RequestContext = {}): Promise<AccountResult> {
  const email = normaliseEmail(input.email);
  const ip = ctx.ip ?? null;
  if (await lockedUntil(db, "customer-email", email)) return { ok: false, error: THROTTLED };
  if (ip && (await lockedUntil(db, "customer-ip", ip))) return { ok: false, error: THROTTLED };
  const c = await db.customer.findUnique({ where: { email } });
  const ok = c?.passwordHash ? await verifyPassword(input.password, c.passwordHash) : false;
  if (!c?.passwordHash) await hashPassword(input.password); // equalise timing for unknown emails and password-less records
  if (!ok || !c) {
    await countFailure(db, "customer-email", email);
    if (ip) await countFailure(db, "customer-ip", ip);
    return { ok: false, error: BAD_CREDENTIALS };
  }
  await clearFailures(db, "customer-email", email);
  return { ok: true, customerId: c.id };
}
