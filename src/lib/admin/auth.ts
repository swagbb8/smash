import { cookies } from "next/headers";
import { randomBytes } from "node:crypto";
import { redirect } from "next/navigation";
import type { PrismaClient } from "@prisma/client";
import { db } from "../db";
import { safeEqual, sha256Hex } from "../security/compare";

const COOKIE = "sm_admin";
export const ADMIN_SESSION_HOURS = 8;

/** Constant-time check of the owner password. Unset, or a placeholder in production, always fails. */
export function checkPassword(input: string): boolean {
  const pw = process.env.ADMIN_PASSWORD ?? "";
  if (!pw || (pw.startsWith("change-me") && process.env.NODE_ENV === "production")) return false;
  return safeEqual(input, pw);
}

/** Creates a server-side owner session with a random 256-bit token. Only the token's hash is stored. */
export async function issueAdminSession(client: PrismaClient = db, now = new Date()) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + ADMIN_SESSION_HOURS * 3_600_000);
  await client.adminSession.deleteMany({ where: { expiresAt: { lt: now } } });
  await client.adminSession.create({ data: { tokenHash: sha256Hex(token), expiresAt } });
  return { token, expiresAt };
}

/** True only for a stored, unexpired session. Revoked and expired tokens are refused by the server. */
export async function isValidAdminToken(token: string, client: PrismaClient = db, now = new Date()): Promise<boolean> {
  const row = await client.adminSession.findUnique({ where: { tokenHash: sha256Hex(token) } });
  return !!row && row.expiresAt > now;
}

export async function revokeAdminToken(token: string, client: PrismaClient = db): Promise<void> {
  await client.adminSession.deleteMany({ where: { tokenHash: sha256Hex(token) } });
}

export async function setAdminCookie() {
  const { token, expiresAt } = await issueAdminSession();
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    path: "/admin",
    expires: expiresAt,
  });
}

/** Revokes the server-side session as well as clearing the browser cookie, so a copied cookie stops working. */
export async function clearAdminCookie() {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token) await revokeAdminToken(token);
  jar.delete({ name: COOKIE, path: "/admin" });
}

/** Like requireAdmin, but answers true/false instead of redirecting (for JSON route handlers under /admin). */
export async function hasAdminSession(): Promise<boolean> {
  const token = (await cookies()).get(COOKIE)?.value;
  return !!token && (await isValidAdminToken(token));
}

export async function requireAdmin() {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token || !(await isValidAdminToken(token))) redirect("/admin/login");
}
