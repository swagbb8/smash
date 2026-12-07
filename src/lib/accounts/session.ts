import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import type { PrismaClient } from "@prisma/client";

export const CUSTOMER_COOKIE = "sm_customer";
export const SESSION_DAYS = 30;

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

/** Creates a session row and sets the cookie. Call only from a server action or route handler. */
export async function startCustomerSession(db: PrismaClient, customerId: string) {
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_DAYS * 86_400_000);
  await db.customerSession.deleteMany({ where: { customerId, expiresAt: { lt: now } } }); // expired rows are never reused
  await db.customerSession.create({ data: { tokenHash: hash(token), customerId, expiresAt } });
  (await cookies()).set(CUSTOMER_COOKIE, token, {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", expires: expiresAt,
  });
}

/** Read-only: safe during render. Returns null when signed out or expired. */
export async function currentCustomer(db: PrismaClient) {
  const token = (await cookies()).get(CUSTOMER_COOKIE)?.value;
  if (!token) return null;
  const s = await db.customerSession.findUnique({ where: { tokenHash: hash(token) }, include: { customer: true } });
  if (!s || s.expiresAt < new Date()) return null;
  return { id: s.customer.id, email: s.customer.email, name: s.customer.name, emailVerified: !!s.customer.emailVerifiedAt };
}

export async function endCustomerSession(db: PrismaClient) {
  const jar = await cookies();
  const token = jar.get(CUSTOMER_COOKIE)?.value;
  if (token) await db.customerSession.deleteMany({ where: { tokenHash: hash(token) } });
  jar.delete(CUSTOMER_COOKIE);
}
