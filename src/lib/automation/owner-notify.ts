import type { AutomationAlert } from "@prisma/client";

/**
 * Hook for telling the owner about an alert (email, push). Called once when an alert with notifyOwner=true is
 * opened (not on every repeat of the same deduplicated alert). Deliberately a no-op here: the notifications
 * worker plugs its outbox in by replacing this body (or by calling setOwnerNotifier) and sets `emailedAt` when sent.
 */
export type OwnerNotifier = (alert: Pick<AutomationAlert, "id" | "kind" | "severity" | "subject" | "message" | "createdAt">) => Promise<void>;

let notifier: OwnerNotifier = async () => {};

export function setOwnerNotifier(fn: OwnerNotifier) {
  notifier = fn;
}

/** Never throws: a failing notifier must not break the job that raised the alert. */
export async function queueOwnerAlert(alert: Parameters<OwnerNotifier>[0]): Promise<void> {
  try {
    await notifier(alert);
  } catch (e) {
    console.error("owner notification hook failed:", (e as Error).message);
  }
}
