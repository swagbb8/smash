import { cookies } from "next/headers";
import { randomUUID } from "node:crypto";

const COOKIE = "sm_visitor";

/** Read-only: safe during page render. Returns null for a first-time visitor. */
export async function readVisitorId(): Promise<string | null> {
  return (await cookies()).get(COOKIE)?.value ?? null;
}

/** Creates the visitor cookie. Only call from Server Actions or Route Handlers (cookies are read-only in render). */
export async function ensureVisitorId(): Promise<string> {
  const jar = await cookies();
  const existing = jar.get(COOKIE)?.value;
  if (existing) return existing;
  const id = randomUUID();
  jar.set(COOKIE, id, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 24 * 365 });
  return id;
}
