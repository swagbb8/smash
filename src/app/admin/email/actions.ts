"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";
import { requeueDead, runEmailDelivery } from "@/lib/email/delivery";
import { enqueueEmail } from "@/lib/email/outbox";
import { saveEmailSettings } from "@/lib/email/settings";
import { removeSuppression, suppress } from "@/lib/email/suppression";
import { isTemplateName } from "@/lib/email/templates";

const back = (msg: string, tab = "") => redirect(`/admin/email?${tab ? `tab=${tab}&` : ""}msg=${encodeURIComponent(msg)}`);

export async function saveEmailSettingsAction(formData: FormData) {
  await requireAdmin();
  const r = await saveEmailSettings(db, {
    provider: String(formData.get("provider") ?? ""),
    fromEmail: String(formData.get("fromEmail") ?? ""),
    fromName: String(formData.get("fromName") ?? ""),
    replyTo: String(formData.get("replyTo") ?? ""),
    adminAlertEmail: String(formData.get("adminAlertEmail") ?? ""),
    liveSendEnabled: formData.get("liveSendEnabled") === "on",
    apiKey: String(formData.get("apiKey") ?? ""),
    webhookSecret: String(formData.get("webhookSecret") ?? ""),
  });
  revalidatePath("/admin/email");
  back(r.ok ? "Email settings saved." : r.error, "settings");
}

/** Queues a sample of one template to the dev outbox only (forceDevOutbox), then runs delivery so it shows up at once. */
export async function sendTestAction(formData: FormData) {
  await requireAdmin();
  const template = String(formData.get("template") ?? "");
  const to = String(formData.get("to") ?? "").trim();
  if (!isTemplateName(template)) return back("Unknown template", "preview");
  const stamp = Date.now().toString(36);
  // Test sends use sample payloads; payload-driven templates would need real ids, so only payload-only templates are sendable.
  const payloads: Record<string, Record<string, unknown>> = {
    password_reset: { token: "TEST-TOKEN-NOT-VALID", name: "Test", hours: 1 },
    email_verification: { token: "TEST-TOKEN-NOT-VALID", name: "Test", hours: 48 },
    admin_job_failure: { title: "Test alert", summary: "Sent from the admin test button.", details: [["Source", "admin test"]] },
    admin_recall: { title: "Test alert", summary: "Sent from the admin test button.", details: [["Source", "admin test"]] },
    admin_low_margin: { title: "Test alert", summary: "Sent from the admin test button.", details: [["Source", "admin test"]] },
    admin_stuck_order: { title: "Test alert", summary: "Sent from the admin test button.", details: [["Source", "admin test"]] },
  };
  if (!payloads[template]) return back("This template reads a real order, refund or customer, so it cannot be test-sent. Use the preview.", "preview");
  const r = await enqueueEmail(db, { template, eventKey: `test-${stamp}`, to, payload: payloads[template], forceDevOutbox: true });
  if (!r.queued) return back(r.reason === "invalid-address" ? "Enter a valid recipient address." : "Already queued.", "preview");
  await runEmailDelivery(db, { limit: 5 });
  back("Test message stored in the dev outbox (nothing was sent).", "outbox");
}

export async function requeueAction(formData: FormData) {
  await requireAdmin();
  const ok = await requeueDead(db, String(formData.get("id") ?? ""));
  back(ok ? "Message re-queued." : "Message is not dead.", "outbox");
}

export async function runDeliveryAction() {
  await requireAdmin();
  const r = await runEmailDelivery(db);
  back(`Delivery ran: ${r.sent} sent, ${r.retried} to retry, ${r.dead} dead, ${r.suppressed} suppressed.`, "outbox");
}

export async function addSuppressionAction(formData: FormData) {
  await requireAdmin();
  const email = String(formData.get("email") ?? "").trim();
  if (!email.includes("@")) return back("Enter an email address.", "suppression");
  await suppress(db, email, "MANUAL", "added by owner");
  back("Address suppressed.", "suppression");
}

export async function removeSuppressionAction(formData: FormData) {
  await requireAdmin();
  await removeSuppression(db, String(formData.get("email") ?? ""));
  back("Suppression removed.", "suppression");
}
