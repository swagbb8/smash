import { describe, expect, it } from "vitest";
import { deliveryEstimate, formatDeliveryDate, HANDLING_DAYS } from "../storefront/delivery";

describe("delivery estimate", () => {
  const now = new Date("2026-12-09T18:00:00Z");
  it("adds handling time to the supplier's max transit days", () => {
    const e = deliveryEstimate(13, now)!;
    expect(e.days).toBe(13 + HANDLING_DAYS);
    expect(formatDeliveryDate(e.by)).toBe("Fri, Dec 25");
  });
  it("shows nothing without a supplier time or when it is too long to be useful", () => {
    expect(deliveryEstimate(null, now)).toBeNull();
    expect(deliveryEstimate(0, now)).toBeNull();
    expect(deliveryEstimate(50, now)).toBeNull();
  });
});
