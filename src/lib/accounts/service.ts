import type { PrismaClient } from "@prisma/client";
import { hashPassword, passwordProblem, verifyPassword } from "./password";

export type AccountResult = { ok: true; customerId: string } | { ok: false; error: string };

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
export const normaliseEmail = (e: string) => e.trim().toLowerCase().slice(0, 254);

export async function signUp(db: PrismaClient, input: { email: string; password: string; name?: string }): Promise<AccountResult> {
  const email = normaliseEmail(input.email);
  if (!EMAIL.test(email)) return { ok: false, error: "Enter a valid email address." };
  const problem = passwordProblem(input.password);
  if (problem) return { ok: false, error: problem };
  const existing = await db.customer.findUnique({ where: { email } });
  if (existing?.passwordHash) return { ok: false, error: "An account already exists for this email. Sign in instead." };
  const passwordHash = await hashPassword(input.password);
  // A customer who previously checked out as a guest claims their account and keeps order history.
  const c = existing
    ? await db.customer.update({ where: { id: existing.id }, data: { passwordHash, name: input.name?.trim() || existing.name } })
    : await db.customer.create({ data: { email, passwordHash, name: input.name?.trim() || null } });
  return { ok: true, customerId: c.id };
}

/** Same message for unknown email and wrong password, to avoid account enumeration. */
export async function signIn(db: PrismaClient, input: { email: string; password: string }): Promise<AccountResult> {
  const c = await db.customer.findUnique({ where: { email: normaliseEmail(input.email) } });
  const ok = c?.passwordHash ? await verifyPassword(input.password, c.passwordHash) : false;
  if (!c || !ok) {
    if (!c) await hashPassword(input.password); // equalise timing for unknown emails
    return { ok: false, error: "Email or password is incorrect." };
  }
  return { ok: true, customerId: c.id };
}
