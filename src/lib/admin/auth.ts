import { cookies } from "next/headers";
import { createHash, timingSafeEqual } from "node:crypto";
import { redirect } from "next/navigation";

const COOKIE = "sm_admin";

function token(): string {
  const pw = process.env.ADMIN_PASSWORD ?? "";
  return createHash("sha256").update(`smash-admin:${pw}`).digest("hex");
}

export function checkPassword(input: string): boolean {
  const pw = process.env.ADMIN_PASSWORD ?? "";
  if (!pw || pw.startsWith("change-me") && process.env.NODE_ENV === "production") return false;
  const a = Buffer.from(input), b = Buffer.from(pw);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function setAdminCookie() {
  const jar = await cookies();
  jar.set(COOKIE, token(), { httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production", path: "/admin", maxAge: 60 * 60 * 8 });
}

export async function clearAdminCookie() {
  (await cookies()).delete({ name: COOKIE, path: "/admin" });
}

export async function requireAdmin() {
  const jar = await cookies();
  const v = jar.get(COOKIE)?.value;
  if (!v || v !== token()) redirect("/admin/login");
}
