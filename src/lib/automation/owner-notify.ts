import { db as defaultDb } from "../db";
import { enqueueOwnerAlert, type OwnerAlertInput, type OwnerAlertResult } from "../email/owner-alerts";

export type { OwnerAlertInput, OwnerAlertResult };

/**
 * Hook called when the automation runtime raises or bumps an alert. Queues an owner email through the outbox
 * (never sends inline) when the alert needs attention; see src/lib/email/owner-alerts.ts for the rules
 * (needs_attention only, 6-hour per-key limit, owner address from Admin > Email, dev outbox by default).
 */
export async function queueOwnerAlert(alert: OwnerAlertInput, db = defaultDb): Promise<OwnerAlertResult> {
  try {
    return await enqueueOwnerAlert(db, alert);
  } catch (e) {
    console.error("owner alert not queued:", (e as Error).message);
    return { queued: false, reason: (e as Error).message };
  }
}
