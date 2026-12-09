import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { validateCouponDraft } from "../promotions/validate";
import { createCoupon, listCoupons, setCouponActive } from "../promotions/admin";
import { quoteCoupon } from "../promotions/service";

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "Coupon","AuditLog" RESTART IDENTITY CASCADE`);
});

const NOW = new Date("2026-12-07T12:00:00Z");
const base = { code: "SPRING10", type: "PERCENT", value: "10" };

describe("coupon form validation (pure)", () => {
  it("normalises the code to uppercase and converts a fixed amount to cents", () => {
    const r = validateCouponDraft({ code: " spring_10 ", type: "FIXED", value: "12.5" }, NOW);
    expect(r).toEqual({ ok: true, value: { code: "SPRING_10", type: "FIXED", value: 1250, expiresAt: null, minSubtotalCents: null } });
  });

  it("refuses a code that normalisation would silently change", () => {
    expect(validateCouponDraft({ ...base, code: "SAVE 10!" }, NOW).ok).toBe(false);
    expect(validateCouponDraft({ ...base, code: "ab" }, NOW).ok).toBe(false);
    expect(validateCouponDraft({ ...base, code: "x".repeat(33) }, NOW).ok).toBe(false);
  });

  it("accepts whole percentages from 1 to 100 only", () => {
    expect(validateCouponDraft({ ...base, value: "100" }, NOW).ok).toBe(true);
    expect(validateCouponDraft({ ...base, value: "101" }, NOW).ok).toBe(false);
    expect(validateCouponDraft({ ...base, value: "7.5" }, NOW).ok).toBe(false);
    expect(validateCouponDraft({ ...base, value: "0" }, NOW).ok).toBe(false);
    expect(validateCouponDraft({ ...base, value: "" }, NOW).ok).toBe(false);
  });

  it("refuses fixed amounts with more than two decimals or above the cap", () => {
    expect(validateCouponDraft({ code: "FLAT", type: "FIXED", value: "12.345" }, NOW).ok).toBe(false);
    expect(validateCouponDraft({ code: "FLAT", type: "FIXED", value: "10001" }, NOW).ok).toBe(false);
  });

  it("rejects an unknown type", () => {
    expect(validateCouponDraft({ ...base, type: "BOGO" }, NOW).ok).toBe(false);
  });

  it("sets expiry to the end of the chosen UTC day and refuses past or impossible dates", () => {
    const r = validateCouponDraft({ ...base, expiresOn: "2026-12-31" }, NOW);
    expect(r.ok && r.value.expiresAt?.toISOString()).toBe("2026-12-31T23:59:59.999Z");
    expect(validateCouponDraft({ ...base, expiresOn: "2026-12-07" }, NOW).ok).toBe(true); // today, still open at noon
    expect(validateCouponDraft({ ...base, expiresOn: "2026-12-06" }, NOW).ok).toBe(false); // yesterday
    expect(validateCouponDraft({ ...base, expiresOn: "2026-11-30" }, NOW).ok).toBe(false);
    expect(validateCouponDraft({ ...base, expiresOn: "2026-02-30" }, NOW).ok).toBe(false);
    expect(validateCouponDraft({ ...base, expiresOn: "31/12/2026" }, NOW).ok).toBe(false);
  });

  it("converts an optional minimum spend to cents", () => {
    const r = validateCouponDraft({ ...base, minSpend: "50" }, NOW);
    expect(r.ok && r.value.minSubtotalCents).toBe(5000);
    expect(validateCouponDraft({ ...base, minSpend: "-1" }, NOW).ok).toBe(false);
  });
});

describe("coupon admin persistence", () => {
  it("creates a coupon that checkout then applies", async () => {
    const draft = validateCouponDraft({ ...base, code: "ADMIN10" }, NOW);
    if (!draft.ok) throw new Error("setup");
    const created = await createCoupon(db, draft.value);
    expect(created.ok).toBe(true);
    const q = await quoteCoupon(db, "admin10", { subtotalCents: 2000, isFirstOrder: true, lines: [{ lineCents: 2000 }] });
    expect(q).toEqual({ code: "ADMIN10", discountCents: 200, profitGuard: false });
  });

  it("refuses a duplicate code with a clear message", async () => {
    const draft = validateCouponDraft({ ...base }, NOW);
    if (!draft.ok) throw new Error("setup");
    expect((await createCoupon(db, draft.value)).ok).toBe(true);
    expect(await createCoupon(db, draft.value)).toEqual({ ok: false, error: "A coupon with this code already exists" });
    expect(await db.coupon.count()).toBe(1);
  });

  it("disabling a coupon makes checkout refuse it, and enabling it again restores it", async () => {
    const draft = validateCouponDraft({ ...base }, NOW);
    if (!draft.ok) throw new Error("setup");
    const { id } = (await createCoupon(db, draft.value)) as { ok: true; id: string };
    const cart = { subtotalCents: 2000, isFirstOrder: true, lines: [{ lineCents: 2000 }] };

    await setCouponActive(db, id, false);
    await expect(quoteCoupon(db, "SPRING10", cart)).rejects.toThrow(/not active/);
    expect((await listCoupons(db))[0].active).toBe(false);

    await setCouponActive(db, id, true);
    await expect(quoteCoupon(db, "SPRING10", cart)).resolves.toMatchObject({ discountCents: 200 });
  });
});
