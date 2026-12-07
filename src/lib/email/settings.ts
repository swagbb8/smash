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

/**
 * Values from the setup wizard (src/lib/ops/stored-config.ts copies them into the environment) or set directly
 * on the host: EMAIL_PROVIDER (resend | postmark), EMAIL_API_KEY, EMAIL_FROM ("Name <addr>" or a bare address).
 * Admin > Email values win where they are set; these fill the gaps. They never authorise live sending on their
 * own: the owner must still tick "Authorise LIVE sending" in Admin > Email.
 */
export function envEmailConfig(env: Record<string, string | undefined> = process.env) {
  const p = (env.EMAIL_PROVIDER ?? "").trim().toLowerCase();
  const provider = p === "resend" || p === "postmark" ? (p as ProviderName) : null;
  const raw = (env.EMAIL_FROM ?? "").trim();
  const m = /^(.*?)\s*<([^<>\s]+)>$/.exec(raw);
  const fromEmail = m ? m[2] : raw;
  return {
    provider,
    apiKey: (env.EMAIL_API_KEY ?? "").trim() || null,
    fromEmail: isValidAddress(fromEmail) ? fromEmail : null,
    fromName: m ? m[1].replace(/^"|"$/g, "").trim() || null : null,
  };
}

interface Resolved { provider: ProviderName; apiKey: string | null; webhookSecret: string | null; keySource: "admin" | "env" | null }

/** Effective provider and key: an explicit Admin > Email choice (provider or saved key) wins; otherwise the wizard/env values. */
function resolve(s: { provider: string; encryptedCredentials: string | null }): Resolved {
  let bundle: Record<string, string> = {};
  if (s.encryptedCredentials) {
    try { bundle = decryptJson(s.encryptedCredentials); } catch { bundle = {}; }
  }
  const env = envEmailConfig();
  const saved = (PROVIDER_NAMES as readonly string[]).includes(s.provider) ? (s.provider as ProviderName) : "dev-outbox";
  const adminChoseProvider = saved !== "dev-outbox" || !!bundle.apiKey;
  const provider = adminChoseProvider ? saved : env.provider ?? "dev-outbox";
  let apiKey: string | null = bundle.apiKey ?? null;
  let keySource: Resolved["keySource"] = apiKey ? "admin" : null;
  // The env key belongs to the env provider; never send it to a different provider.
  if (!apiKey && env.apiKey && env.provider === provider) { apiKey = env.apiKey; keySource = "env"; }
  return { provider, apiKey, webhookSecret: bundle.webhookSecret ?? null, keySource };
}

export async function getEmailConfig(db: PrismaClient): Promise<EmailConfig & { keySource: "admin" | "env" | null }> {
  const s = await getEmailSettings(db);
  const r = resolve(s);
  const env = envEmailConfig();
  return {
    provider: r.provider,
    fromEmail: s.fromEmail || env.fromEmail || brand.supportEmail,
    fromName: s.fromName || env.fromName || brand.name,
    replyTo: s.replyTo,
    adminAlertEmail: s.adminAlertEmail,
    liveSendEnabled: s.liveSendEnabled,
    hasApiKey: !!r.apiKey,
    hasWebhookSecret: !!r.webhookSecret,
    keySource: r.keySource,
  };
}

/** Decrypts the provider credentials. Server-side only; nothing here ever reaches the browser. */
export async function getEmailCredentials(db: PrismaClient): Promise<{ apiKey?: string; webhookSecret?: string }> {
  const r = resolve(await getEmailSettings(db));
  return { apiKey: r.apiKey ?? undefined, webhookSecret: r.webhookSecret ?? undefined };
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
    const env = envEmailConfig();
    if (input.provider === "dev-outbox") return { ok: false, error: "Choose Resend or Postmark before authorising live sending" };
    if (!bundle.apiKey && !(env.apiKey && env.provider === input.provider)) return { ok: false, error: "Save the provider API key (here or in the setup wizard) before authorising live sending" };
    if (!fromEmail && !env.fromEmail) return { ok: false, error: "Set a sender address on a domain you have verified with the provider" };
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
