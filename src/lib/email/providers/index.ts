import type { PrismaClient } from "@prisma/client";
import { getEmailConfig, getEmailCredentials } from "../settings";
import type { EmailProvider } from "../types";
import { DevOutboxProvider } from "./dev";
import { PostmarkProvider } from "./postmark";
import { ResendProvider } from "./resend";

export interface ProviderChoice { provider: EmailProvider; live: boolean; reason?: string }

/**
 * Chooses the provider for one message. A real provider is used only when ALL hold:
 * the owner picked it, an API key is saved, the owner authorised live sending, and the message is not a
 * test send. Otherwise the dev outbox handles it. Tests inject `fetchImpl`; without it, real providers are
 * refused under Vitest so a test can never reach the network.
 */
export async function chooseProvider(db: PrismaClient, opts: { forceDevOutbox?: boolean; fetchImpl?: typeof fetch } = {}): Promise<ProviderChoice> {
  const dev = { provider: new DevOutboxProvider(), live: false };
  if (opts.forceDevOutbox) return { ...dev, reason: "test send" };
  const cfg = await getEmailConfig(db);
  if (cfg.provider === "dev-outbox") return dev;
  if (!cfg.liveSendEnabled) return { ...dev, reason: `${cfg.provider} selected but live sending is not authorised` };
  if (!cfg.hasApiKey) return { ...dev, reason: `${cfg.provider} selected but no API key is saved` };
  const fetchImpl = opts.fetchImpl ?? (process.env.VITEST ? undefined : fetch);
  if (!fetchImpl) return { ...dev, reason: "real providers are disabled under test" };
  const { apiKey } = await getEmailCredentials(db);
  if (!apiKey) return { ...dev, reason: "API key could not be read" };
  return { provider: cfg.provider === "resend" ? new ResendProvider(apiKey, fetchImpl) : new PostmarkProvider(apiKey, fetchImpl), live: true };
}
