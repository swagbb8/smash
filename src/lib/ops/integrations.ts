import type { PrismaClient } from "@prisma/client";
import { decryptJson, encryptJson } from "../security/secrets";
import { isLiveStripeKey } from "./env";

// Encrypted storage for non-supplier connections, used by the setup wizard. Same AES-256-GCM envelope and
// SECRETS_KEY as supplier credentials (src/lib/supplier/connections.ts). Secret values are never returned:
// views expose only whether a field is saved.

export type IntegrationCode = "stripe" | "email";
export type IntegrationStatus = "NOT_CONFIGURED" | "SAVED_UNTESTED" | "VERIFIED" | "FAILED";

export interface FieldDef { key: string; label: string; secret: boolean; help: string; optional?: boolean }

export const INTEGRATIONS: Record<IntegrationCode, { name: string; fields: FieldDef[] }> = {
  stripe: {
    name: "Stripe",
    fields: [
      { key: "secretKey", label: "Secret key (sk_test_... for testing)", secret: true, help: "Stripe dashboard, Developers, API keys. Use the TEST key." },
      { key: "webhookSecret", label: "Webhook signing secret (whsec_...)", secret: true, help: "Stripe dashboard, Developers, Webhooks, your endpoint, Signing secret." },
    ],
  },
  email: {
    name: "Email provider",
    fields: [
      { key: "provider", label: "Provider (resend or postmark)", secret: false, help: "Which service sends your customer emails." },
      { key: "apiKey", label: "API key or server token", secret: true, help: "Created in the provider's dashboard." },
      { key: "fromAddress", label: "From address (must be on a domain you verified)", secret: false, help: "For example orders@yourdomain.com" },
    ],
  },
};

type Bundle = Record<string, string>;

async function readBundle(db: PrismaClient, code: IntegrationCode): Promise<Bundle> {
  const row = await db.integrationConfig.findUnique({ where: { code } });
  return row?.encryptedCredentials ? decryptJson(row.encryptedCredentials) : {};
}

export function stripeKeyMode(key: string): "test" | "live" | null {
  if (/^(sk|rk)_test_[A-Za-z0-9]{8,}$/.test(key)) return "test";
  if (isLiveStripeKey(key) && /^(sk|rk)_live_[A-Za-z0-9]{8,}$/.test(key)) return "live";
  return null;
}

export interface SaveOptions {
  /** Must be true to store a LIVE Stripe key. The wizard sets it only from an explicit tick box. */
  confirmLive?: boolean;
}

export async function saveIntegration(db: PrismaClient, code: IntegrationCode, input: Bundle, opts: SaveOptions = {}) {
  const def = INTEGRATIONS[code];
  if (!def) throw new Error(`unknown integration ${code}`);
  const existing = await readBundle(db, code);
  const next: Bundle = { ...existing };
  const changed: string[] = [];
  for (const f of def.fields) {
    const v = (input[f.key] ?? "").trim();
    if (v && v !== next[f.key]) { next[f.key] = v; changed.push(f.key); }
  }
  let mode: string | null = null;
  let liveConfirmedAt: Date | null | undefined;
  if (code === "stripe") {
    if (next.secretKey) {
      const m = stripeKeyMode(next.secretKey);
      if (!m) throw new Error("That does not look like a Stripe secret key (expected sk_test_... or sk_live_...)");
      if (m === "live" && changed.includes("secretKey") && !opts.confirmLive) {
        throw new Error("This is a LIVE key. Live keys are refused unless you tick the confirmation that real customer payments will be charged.");
      }
      mode = m;
      if (m === "test") liveConfirmedAt = null;
      else if (changed.includes("secretKey")) liveConfirmedAt = new Date();
    } else throw new Error("A Stripe secret key is required");
    if (next.webhookSecret && !/^whsec_[A-Za-z0-9]{8,}$/.test(next.webhookSecret)) throw new Error("The webhook signing secret should start with whsec_");
  } else {
    if (!next.provider || !["resend", "postmark"].includes(next.provider.toLowerCase())) throw new Error("Provider must be resend or postmark");
    next.provider = next.provider.toLowerCase();
    if (!next.apiKey) throw new Error("An API key is required");
    if (!next.fromAddress || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next.fromAddress)) throw new Error("A valid from address is required");
  }
  const data = {
    encryptedCredentials: encryptJson(next),
    status: "SAVED_UNTESTED" as const,
    mode,
    lastTestAt: null,
    lastTestMessage: null,
    ...(liveConfirmedAt !== undefined ? { liveConfirmedAt } : {}),
  };
  await db.integrationConfig.upsert({ where: { code }, create: { code, ...data }, update: data });
  // Field names only, never values.
  await db.auditLog.create({ data: { actor: "owner", action: `integration.${code}.saved`, detail: { fields: changed, mode } } });
}

/** Read-only checks against the provider. Only a successful response can produce VERIFIED. */
export async function testIntegration(db: PrismaClient, code: IntegrationCode, fetchImpl: typeof fetch = fetch): Promise<{ ok: boolean; message: string }> {
  const row = await db.integrationConfig.findUnique({ where: { code } });
  if (!row?.encryptedCredentials) throw new Error("Save the credentials first");
  const b = decryptJson(row.encryptedCredentials);
  let ok = false;
  let message: string;
  try {
    if (code === "stripe") {
      const live = row.mode === "live";
      const r = await fetchImpl("https://api.stripe.com/v1/balance", { headers: { authorization: `Bearer ${b.secretKey}` }, signal: AbortSignal.timeout(10_000) });
      ok = r.ok;
      message = r.ok ? `Stripe accepted the ${live ? "LIVE" : "test"} key (read-only balance check; nothing was charged).` : r.status === 401 ? "Stripe rejected the key (401). Check you copied the whole key." : `Stripe answered HTTP ${r.status}.`;
    } else if (b.provider === "postmark") {
      const r = await fetchImpl("https://api.postmarkapp.com/server", { headers: { "x-postmark-server-token": b.apiKey, accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
      ok = r.ok;
      message = r.ok ? "Postmark accepted the server token. A test email has not been sent." : `Postmark answered HTTP ${r.status}.`;
    } else {
      const r = await fetchImpl("https://api.resend.com/domains", { headers: { authorization: `Bearer ${b.apiKey}` }, signal: AbortSignal.timeout(10_000) });
      ok = r.ok;
      message = r.ok ? "Resend accepted the API key. A test email has not been sent." : r.status === 401 || r.status === 403 ? "Resend refused to list domains. A sending-only key does this too, so the key could not be verified from here." : `Resend answered HTTP ${r.status}.`;
    }
  } catch (e) {
    message = `Could not reach the provider: ${(e as Error).message}`;
  }
  await db.integrationConfig.update({ where: { code }, data: { status: ok ? "VERIFIED" : "FAILED", lastTestAt: new Date(), lastTestMessage: message.slice(0, 300) } });
  await db.auditLog.create({ data: { actor: "owner", action: `integration.${code}.test`, detail: { ok } } });
  return { ok, message };
}

export interface IntegrationView {
  code: IntegrationCode;
  name: string;
  status: IntegrationStatus;
  mode: string | null;
  liveConfirmed: boolean;
  lastTestAt: string | null;
  lastTestMessage: string | null;
  fields: { key: string; label: string; secret: boolean; help: string; saved: boolean; value?: string }[];
}

/** What the wizard may show. Secret fields carry only `saved`. Non-secret fields (provider, from address) are echoed. */
export async function integrationView(db: PrismaClient, code: IntegrationCode): Promise<IntegrationView> {
  const def = INTEGRATIONS[code];
  const row = await db.integrationConfig.findUnique({ where: { code } });
  const b = row?.encryptedCredentials ? decryptJson(row.encryptedCredentials) : {};
  return {
    code, name: def.name,
    status: (row?.status as IntegrationStatus | undefined) ?? "NOT_CONFIGURED",
    mode: row?.mode ?? null,
    liveConfirmed: !!row?.liveConfirmedAt,
    lastTestAt: row?.lastTestAt?.toISOString() ?? null,
    lastTestMessage: row?.lastTestMessage ?? null,
    fields: def.fields.map((f) => ({ key: f.key, label: f.label, secret: f.secret, help: f.help, saved: !!b[f.key], ...(f.secret ? {} : { value: b[f.key] }) })),
  };
}
