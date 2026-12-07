import type { PrismaClient } from "@prisma/client";
import { decryptJson, encryptJson } from "../security/secrets";
import { brand } from "@/config/brand";
import { isValidAddress } from "./addr";
import { PROVIDER_NAMES, type ProviderName } from "./types";

export interface EmailConfig {
  provider: ProviderName;
  fromEmail: string;
  fromName: string;
  replyTo: string | null;
  adminAlertEmail: string | null;
  liveSendEnabled: boolean;
  hasApiKey: boolean;
  hasWebhookSecret: boolean;
}

export async function getEmailSettings(db: PrismaClient) {
  // find-then-create: parallel workers racing on the first call must not trip the primary key.
  const found = await db.emailSettings.findUnique({ where: { id: "singleton" } });
  if (found) return found;
  try {
    return await db.emailSettings.create({ data: { id: "singleton" } });
  } catch {
    return db.emailSettings.findUniqueOrThrow({ where: { id: "singleton" } });
  }
}

export async function getEmailConfig(db: PrismaClient): Promise<EmailConfig> {
  const s = await getEmailSettings(db);
  let bundle: Record<string, string> = {};
  if (s.encryptedCredentials) {
    try { bundle = decryptJson(s.encryptedCredentials); } catch { bundle = {}; }
  }
  return {
    provider: (PROVIDER_NAMES as readonly string[]).includes(s.provider) ? (s.provider as ProviderName) : "dev-outbox",
    fromEmail: s.fromEmail || brand.supportEmail,
    fromName: s.fromName || brand.name,
    replyTo: s.replyTo,
    adminAlertEmail: s.adminAlertEmail,
    liveSendEnabled: s.liveSendEnabled,
    hasApiKey: !!bundle.apiKey,
    hasWebhookSecret: !!bundle.webhookSecret,
  };
}

/** Decrypts the provider credentials. Server-side only; nothing here ever reaches the browser. */
export async function getEmailCredentials(db: PrismaClient): Promise<{ apiKey?: string; webhookSecret?: string }> {
  const s = await getEmailSettings(db);
  if (!s.encryptedCredentials) return {};
  const b = decryptJson(s.encryptedCredentials);
  return { apiKey: b.apiKey, webhookSecret: b.webhookSecret };
}

export interface SaveEmailSettingsInput {
  provider: string;
  fromEmail: string;
  fromName: string;
  replyTo?: string;
  adminAlertEmail?: string;
  liveSendEnabled: boolean;
  /** Blank keeps the saved key. */
  apiKey?: string;
  webhookSecret?: string;
}

/** Validates, then saves. Turning on live sending needs a real provider, a saved key and a valid sender address. */
export async function saveEmailSettings(db: PrismaClient, input: SaveEmailSettingsInput): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!(PROVIDER_NAMES as readonly string[]).includes(input.provider)) return { ok: false, error: "Unknown provider" };
  const fromEmail = input.fromEmail.trim();
  if (fromEmail && !isValidAddress(fromEmail)) return { ok: false, error: "Sender address is not a valid email" };
  const replyTo = input.replyTo?.trim() || null;
  if (replyTo && !isValidAddress(replyTo)) return { ok: false, error: "Reply-to address is not a valid email" };
  const adminAlertEmail = input.adminAlertEmail?.trim().toLowerCase() || null;
  if (adminAlertEmail && !isValidAddress(adminAlertEmail)) return { ok: false, error: "Admin alert address is not a valid email" };

  const current = await getEmailSettings(db);
  let bundle: Record<string, string> = {};
  if (current.encryptedCredentials) bundle = decryptJson(current.encryptedCredentials);
  if (input.apiKey?.trim()) bundle.apiKey = input.apiKey.trim();
  if (input.webhookSecret?.trim()) bundle.webhookSecret = input.webhookSecret.trim();
  // A key belongs to one provider; switching provider drops it so a Resend key is never sent to Postmark.
  if (current.provider !== input.provider && !input.apiKey?.trim()) delete bundle.apiKey;

  if (input.liveSendEnabled) {
    if (input.provider === "dev-outbox") return { ok: false, error: "Choose Resend or Postmark before authorising live sending" };
    if (!bundle.apiKey) return { ok: false, error: "Save the provider API key before authorising live sending" };
    if (!fromEmail) return { ok: false, error: "Set a sender address on a domain you have verified with the provider" };
  }
  const encryptedCredentials = Object.keys(bundle).length ? encryptJson(bundle) : null;
  await db.emailSettings.upsert({
    where: { id: "singleton" },
    update: { provider: input.provider, fromEmail, fromName: input.fromName.trim().slice(0, 80), replyTo, adminAlertEmail, liveSendEnabled: input.liveSendEnabled, encryptedCredentials },
    create: { id: "singleton", provider: input.provider, fromEmail, fromName: input.fromName.trim().slice(0, 80), replyTo, adminAlertEmail, liveSendEnabled: input.liveSendEnabled, encryptedCredentials },
  });
  await db.auditLog.create({ data: { actor: "owner", action: "email.settings.saved", detail: { provider: input.provider, liveSendEnabled: input.liveSendEnabled, keySaved: !!bundle.apiKey } } });
  return { ok: true };
}
