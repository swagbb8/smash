"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { signUp, signIn } from "@/lib/accounts/service";
import { startCustomerSession, endCustomerSession, currentCustomer } from "@/lib/accounts/session";
import { clientIp } from "@/lib/security/request";
import { requestEmailVerification, requestPasswordReset, resetPassword, verifyEmail } from "@/lib/accounts/tokens";
import { createSubscription, changeSubscription } from "@/lib/subscriptions/service";
import { isProductSlug } from "@/lib/storefront/recent";
import { stripeMode } from "@/lib/payments/stripe";
import type { SubStatus } from "@/lib/subscriptions/logic";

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

/**
 * Creates a subscription from the product page. The consent checkbox must be ticked; the server
 * re-checks it and records the wording and version it generated itself.
 */
export async function subscribeAction(formData: FormData) {
  const slug = String(formData.get("slug") ?? "");
  const productPath = isProductSlug(slug) ? `/product/${slug}` : "/shop";
  const customer = await currentCustomer(db);
  if (!customer) redirect(`/account?error=${encodeURIComponent("Sign in to subscribe")}`);
  const r = await createSubscription(db, {
    customerId: customer.id,
    customerEmail: customer.email,
    variantId: String(formData.get("variantId") ?? ""),
    interval: Number(formData.get("interval")),
    consentAccepted: formData.get("consent") === "on",
    testMode: stripeMode() !== "live",
  });
  if (!r.ok) redirect(`${productPath}?subError=${encodeURIComponent(r.error)}`);
  redirect("/account?subscribed=1");
}

/**
 * Pause, resume or cancel. Only this subscription row changes: the session cookie is untouched,
 * so cancelling never signs the customer out.
 */
export async function changeSubscriptionAction(formData: FormData) {
  const customer = await currentCustomer(db);
  if (!customer) redirect("/account");
  const next = String(formData.get("next") ?? "");
  if (next !== "ACTIVE" && next !== "PAUSED" && next !== "CANCELLED") redirect("/account?subError=Unknown%20action");
  const r = await changeSubscription(db, {
    customerId: customer.id,
    subscriptionId: String(formData.get("subscriptionId") ?? ""),
    next: next as SubStatus,
  });
  revalidatePath("/account");
  if (!r.ok) redirect(`/account?subError=${encodeURIComponent(r.error)}`);
}

export async function requestResetAction(formData: FormData) {
  await requestPasswordReset(db, String(formData.get("email") ?? ""), { ip: clientIp(await headers()) });
  redirect("/account/forgot?sent=1"); // same destination whether or not the address has an account
}

export async function resetPasswordAction(formData: FormData) {
  const token = String(formData.get("token") ?? "");
  const r = await resetPassword(db, token, String(formData.get("password") ?? ""), { ip: clientIp(await headers()) });
  if (!r.ok) redirect(`/account/reset?token=${encodeURIComponent(token)}&error=${encodeURIComponent(r.error)}`);
  redirect(`/account?notice=${encodeURIComponent("Password changed. Sign in with your new password.")}`);
}

export async function verifyEmailAction(formData: FormData) {
  const token = String(formData.get("token") ?? "");
  const r = await verifyEmail(db, token, { ip: clientIp(await headers()) });
  if (!r.ok) redirect(`/account/verify?token=${encodeURIComponent(token)}&error=${encodeURIComponent(r.error)}`);
  redirect(`/account?notice=${encodeURIComponent("Email confirmed. Thank you.")}`);
}

export async function resendVerificationAction() {
  const customer = await currentCustomer(db);
  if (!customer) redirect("/account");
  await requestEmailVerification(db, customer.id);
  redirect(`/account?notice=${encodeURIComponent("If your email is not confirmed yet, we sent a new link.")}`);
}
