"use server";

import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { signUp, signIn } from "@/lib/accounts/service";
import { startCustomerSession, endCustomerSession } from "@/lib/accounts/session";

export async function signUpAction(formData: FormData) {
  const r = await signUp(db, {
    email: String(formData.get("email") ?? ""),
    password: String(formData.get("password") ?? ""),
    name: String(formData.get("name") ?? ""),
  });
  if (!r.ok) redirect(`/account?error=${encodeURIComponent(r.error)}`);
  await startCustomerSession(db, r.customerId);
  redirect("/account");
}

export async function signInAction(formData: FormData) {
  const r = await signIn(db, { email: String(formData.get("email") ?? ""), password: String(formData.get("password") ?? "") });
  if (!r.ok) redirect(`/account?error=${encodeURIComponent(r.error)}`);
  await startCustomerSession(db, r.customerId);
  redirect("/account");
}

export async function signOutAction() {
  await endCustomerSession(db);
  redirect("/account");
}
