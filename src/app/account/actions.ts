"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { signUp, signIn } from "@/lib/accounts/service";
import { startCustomerSession, endCustomerSession } from "@/lib/accounts/session";
import { clientIp } from "@/lib/security/request";

export async function signUpAction(formData: FormData) {
  const r = await signUp(db, {
    email: String(formData.get("email") ?? ""),
    password: String(formData.get("password") ?? ""),
    name: String(formData.get("name") ?? ""),
  }, { ip: clientIp(await headers()) });
  if (!r.ok) redirect(`/account?error=${encodeURIComponent(r.error)}`);
  await startCustomerSession(db, r.customerId);
  redirect("/account");
}

export async function signInAction(formData: FormData) {
  const r = await signIn(db, { email: String(formData.get("email") ?? ""), password: String(formData.get("password") ?? "") }, { ip: clientIp(await headers()) });
  if (!r.ok) redirect(`/account?error=${encodeURIComponent(r.error)}`);
  await startCustomerSession(db, r.customerId);
  redirect("/account");
}

export async function signOutAction() {
  await endCustomerSession(db);
  redirect("/account");
}
