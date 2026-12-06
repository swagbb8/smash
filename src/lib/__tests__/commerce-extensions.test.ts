import { describe, expect, it } from "vitest";
import { checkIngestible, type IngestibleRecord } from "../compliance/ingestible";
import { planShipment, shippingQuote, type ShipItem } from "../shipping/weight";
import { applyCoupon, normaliseCode, type Coupon } from "../promotions/coupons";
import { consentText, SUBSCRIPTION_CONSENT_VERSION, validateConsent, transition, isDueForCharge, subscriptionPriceCents, nextRunAfter } from "../subscriptions/logic";
import { quoteSalesTax } from "../tax/sales-tax";
import { DEPARTMENTS, isIngestibleSlug, allCategorySlugs } from "../catalog/taxonomy";

const goodFood: IngestibleRecord = {
  title: "Whey Isolate Chocolate 2lb", category: "Protein Powders & Creatine",
  ingredients: "Whey protein isolate, cocoa, natural flavor", nutritionFactsPresent: true,
  allergens: ["milk"], caffeineMgPerServing: null, expirationDate: "2028-06-30", lotOrBatch: "L2401",
  manufacturer: "Example Labs", countryOfOrigin: "US", supplierCertificateOfAnalysis: true,
  shipsToStates: ["IL", "CA"], description: "Chocolate whey protein isolate.",
};

describe("ingestible compliance gate", () => {
  it("publishes a fully documented product", () => {
    expect(checkIngestible(goodFood)).toEqual({ publishable: true, warnings: [] });
  });
  it("blocks steroids, SARMs and stimulant drugs by name", () => {
    const r = checkIngestible({ ...goodFood, title: "Dianabol 50mg tablets" });
    expect(r.publishable).toBe(false);
    const r2 = checkIngestible({ ...goodFood, ingredients: "Ostarine, whey" });
    expect(r2.publishable).toBe(false);
  });
  it("blocks disease-treatment and unsupported claims", () => {
    const r = checkIngestible({ ...goodFood, description: "This powder cures diabetes." });
    expect(r.publishable).toBe(false);
    const r2 = checkIngestible({ ...goodFood, description: "FDA approved. Clinically proven to lose 20 lbs." });
    expect(r2.publishable).toBe(false);
  });
  it("requires ingredients, facts, allergens, caffeine, expiry, lot and origin", () => {
    const r = checkIngestible({ ...goodFood, ingredients: "", nutritionFactsPresent: false, expirationDate: null, lotOrBatch: null, countryOfOrigin: undefined, manufacturer: undefined, allergens: undefined as unknown as string[], caffeineMgPerServing: undefined });
    expect(r.publishable).toBe(false);
    if (!r.publishable) expect(r.reasons.length).toBeGreaterThanOrEqual(7);
  });
  it("rejects expired and recalled product", () => {
    expect(checkIngestible({ ...goodFood, expirationDate: "2020-01-01" }).publishable).toBe(false);
    expect(checkIngestible({ ...goodFood, recalled: true }).publishable).toBe(false);
  });
  it("warns on high caffeine and missing COA without blocking", () => {
    const r = checkIngestible({ ...goodFood, caffeineMgPerServing: 300, supplierCertificateOfAnalysis: false });
    expect(r.publishable).toBe(true);
    if (r.publishable) expect(r.warnings.length).toBe(2);
  });
});

describe("weight-based shipping", () => {
  it("packs a 24-can beverage case by case weight, not per unit", () => {
    const items: ShipItem[] = [{ variantId: "v", quantity: 24, unitWeightG: 355, unitsPerCase: 12, caseWeightG: 4700, dimsCm: [30, 20, 12] }];
    const plan = planShipment(items);
    expect(plan.packages).toHaveLength(2);
    expect(plan.packages[0].weightG).toBe(4700);
  });
  it("uses dimensional weight when the box is light but bulky", () => {
    const plan = planShipment([{ variantId: "v", quantity: 1, unitWeightG: 300, dimsCm: [60, 40, 40] }]);
    expect(plan.packages[0].chargeableG).toBe(Math.round((60 * 40 * 40) / 5000 * 1000));
  });
  it("reports unrated packages when no tier covers the weight, and marks quotes as estimated", () => {
    const q = shippingQuote([{ variantId: "v", quantity: 1, unitWeightG: 40000 }], [{ upToG: 30000, costCents: 500 }], { maxPackageG: 50000 });
    expect(q.unratedPackages).toBe(1);
    expect(q.estimated).toBe(true);
  });
});

describe("coupons", () => {
  const base: Coupon = { code: "WELCOME10", type: "PERCENT", value: 10, active: true };
  const cart = { subtotalCents: 5000, lines: [{ lineCents: 5000 }], isFirstOrder: true };
  it("applies a percent discount and normalises codes", () => {
    expect(applyCoupon(base, cart)).toEqual({ ok: true, discountCents: 500 });
    expect(normaliseCode("  welcome-10 !! ")).toBe("WELCOME-10");
  });
  it("enforces expiry, redemption cap, minimum spend and first-order rules", () => {
    expect(applyCoupon({ ...base, expiresAt: new Date("2020-01-01") }, cart).ok).toBe(false);
    expect(applyCoupon({ ...base, maxRedemptions: 5, redemptions: 5 }, cart).ok).toBe(false);
    expect(applyCoupon({ ...base, minSubtotalCents: 9000 }, cart).ok).toBe(false);
    expect(applyCoupon({ ...base, firstOrderOnly: true }, { ...cart, isFirstOrder: false }).ok).toBe(false);
  });
  it("applies only to eligible categories and never exceeds the cart", () => {
    const c = applyCoupon({ ...base, type: "FIXED", value: 99999, categoryIds: ["tools"] }, { subtotalCents: 3000, lines: [{ categoryId: "tools", lineCents: 1000 }, { categoryId: "beauty", lineCents: 2000 }], isFirstOrder: true });
    expect(c).toEqual({ ok: true, discountCents: 1000 });
  });
});

describe("subscriptions", () => {
  it("requires matching current consent for 30, 60 or 90 days only", () => {
    const consent = { customerEmail: "a@b.co", acceptedAt: new Date(), textVersion: SUBSCRIPTION_CONSENT_VERSION, interval: 30 as const };
    expect(validateConsent(consent, 30).ok).toBe(true);
    expect(validateConsent(consent, 60).ok).toBe(false);
    expect(validateConsent({ ...consent, textVersion: "old" }, 30).ok).toBe(false);
    expect(validateConsent(undefined, 30).ok).toBe(false);
    expect(validateConsent({ ...consent, interval: 45 as never }, 45).ok).toBe(false);
    expect(consentText(60)).toContain("every 60 days");
  });
  it("allows cancel from any state, blocks reactivating a cancelled subscription", () => {
    expect(transition("ACTIVE", "CANCELLED").ok).toBe(true);
    expect(transition("PAUSED", "CANCELLED").ok).toBe(true);
    expect(transition("CANCELLED", "ACTIVE").ok).toBe(false);
    expect(transition("ACTIVE", "PAUSED").ok).toBe(true);
  });
  it("charges only when active and due", () => {
    const now = new Date("2026-12-10");
    expect(isDueForCharge({ status: "ACTIVE", nextRunAt: new Date("2026-12-09") }, now)).toBe(true);
    expect(isDueForCharge({ status: "PAUSED", nextRunAt: new Date("2026-12-09") }, now)).toBe(false);
    expect(isDueForCharge({ status: "CANCELLED", nextRunAt: new Date("2026-12-09") }, now)).toBe(false);
    expect(nextRunAfter(new Date("2026-01-01"), 30).toISOString().slice(0, 10)).toBe("2026-01-31");
    expect(subscriptionPriceCents(1000, 10)).toBe(900);
  });
});

describe("sales tax", () => {
  const table = { "US-IL": 0.0625 };
  it("charges only in registered states that have a configured rate", () => {
    expect(quoteSalesTax({ country: "US", state: "IL" }, 10000, table, ["IL"]).taxCents).toBe(625);
    expect(quoteSalesTax({ country: "US", state: "CA" }, 10000, table, ["IL"]).status).toBe("NO_NEXUS");
    expect(quoteSalesTax({ country: "US", state: "IL" }, 10000, {}, ["IL"]).status).toBe("UNCONFIGURED");
  });
});

describe("taxonomy", () => {
  it("contains every required department and flags ingestibles", () => {
    const names = DEPARTMENTS.flatMap((d) => [d.name, ...(d.children?.map((c) => c.name) ?? [])]).join("|");
    for (const n of ["Men's", "Women's", "Electronics", "Automotive", "Protein", "Pre-Workout", "Pet", "Furniture", "Home Decor", "Tools", "Beauty", "Toys", "Jewelry", "Outdoor", "Groceries", "Fitness Equipment"]) {
      expect(names).toContain(n);
    }
    expect(isIngestibleSlug("protein-powders-creatine")).toBe(true);
    expect(isIngestibleSlug("tools")).toBe(false);
    expect(new Set(allCategorySlugs()).size).toBe(allCategorySlugs().length);
  });
});
