import type { PrismaClient } from "@prisma/client";
import { db as defaultDb } from "../db";
import { decryptJson } from "../security/secrets";
import { isLiveStripeKey } from "./env";

// Fills process.env from the wizard's encrypted storage. Rules:
//  - A value the host already set always wins; stored values only fill gaps.
//  - A LIVE Stripe key is applied only if the host sets ALLOW_LIVE_STRIPE=true AND the owner ticked the live
//    confirmation when saving it. Otherwise it is ignored (the app keeps running without Stripe).
const appliedByUs = new Set<string>();

export async function applyStoredIntegrations(client: PrismaClient = defaultDb, env: Record<string, string | undefined> = process.env): Promise<string[]> {
  const rows = await client.integrationConfig.findMany();
  const applied: string[] = [];
  const set = (name: string, value: string | undefined) => {
    if (!value) return;
    const hostOwned = env[name] && !appliedByUs.has(name);
    if (hostOwned) return;
    env[name] = value;
    appliedByUs.add(name);
    applied.push(name);
  };
  for (const row of rows) {
    if (!row.encryptedCredentials) continue;
    let b: Record<string, string>;
    try { b = decryptJson(row.encryptedCredentials); } catch { continue; }
    if (row.code === "stripe") {
      if (isLiveStripeKey(b.secretKey) && !(env.ALLOW_LIVE_STRIPE === "true" && row.liveConfirmedAt)) continue;
      set("STRIPE_SECRET_KEY", b.secretKey);
      set("STRIPE_WEBHOOK_SECRET", b.webhookSecret);
    } else if (row.code === "email") {
      set("EMAIL_PROVIDER", b.provider);
      set("EMAIL_API_KEY", b.apiKey);
      set("EMAIL_FROM", b.fromAddress);
    }
  }
  return applied;
}

// Serverless instances and the worker live for hours, so settings the owner saves in the wizard later must still
// reach them: re-read the stored values at most every 30 s before anything that uses Stripe or email.
let refreshedAt = 0;
export async function refreshStoredIntegrations(force = false): Promise<void> {
  if (!force && Date.now() - refreshedAt < 30_000) return;
  refreshedAt = Date.now();
  try {
    await applyStoredIntegrations();
  } catch {
    // Database unavailable: keep the values already loaded.
  }
}
