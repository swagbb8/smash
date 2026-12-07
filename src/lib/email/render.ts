import type { PrismaClient } from "@prisma/client";
import { render, siteUrl, type Rendered } from "./layout";
import { TEMPLATES, type TemplateName } from "./templates";
import { unsubscribeUrl } from "./suppression";

/** Renders a template from live data (what the delivery job does). */
export async function renderFromPayload(db: PrismaClient, template: TemplateName, payload: Record<string, unknown>, to: string): Promise<Rendered & { unsubscribeUrl?: string }> {
  const def = TEMPLATES[template];
  const data = await def.load(db, payload);
  const unsub = def.category === "NOTIFICATION" ? unsubscribeUrl(siteUrl(), to) : undefined;
  return { ...render(def.content(data, { siteUrl: siteUrl(), reason: def.reason, unsubscribeUrl: unsub }), { siteUrl: siteUrl(), reason: def.reason, unsubscribeUrl: unsub }), unsubscribeUrl: unsub };
}

/** Renders a template with sample data, for the admin preview. Reads nothing from the database. */
export function renderSample(template: TemplateName, to = "preview@example.com"): Rendered {
  const def = TEMPLATES[template];
  let unsub: string | undefined;
  if (def.category === "NOTIFICATION") {
    try { unsub = unsubscribeUrl(siteUrl(), to); } catch { unsub = `${siteUrl()}/unsubscribe`; }
  }
  const ctx = { siteUrl: siteUrl(), reason: def.reason, unsubscribeUrl: unsub };
  return render(def.content(def.sample(), ctx), ctx);
}
