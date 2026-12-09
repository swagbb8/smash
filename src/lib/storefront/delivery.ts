/**
 * Delivery estimate for the product page, from the supplier's quoted maximum transit time.
 * HANDLING_DAYS covers the supplier packing and handing the parcel to the carrier.
 * We only show the latest likely date ("by …"), never a promise, and nothing at all when the supplier gave no time.
 */
export const HANDLING_DAYS = 3;
export const MAX_SHOWN_DAYS = 30;

export function deliveryEstimate(maxTransitDays: number | null | undefined, now = new Date()): { by: Date; days: number } | null {
  if (maxTransitDays == null || !Number.isFinite(maxTransitDays) || maxTransitDays <= 0) return null;
  const days = Math.ceil(maxTransitDays) + HANDLING_DAYS;
  if (days > MAX_SHOWN_DAYS) return null;
  const by = new Date(now);
  by.setUTCDate(by.getUTCDate() + days);
  return { by, days };
}

export function formatDeliveryDate(d: Date): string {
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "America/Chicago" });
}
