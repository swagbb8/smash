import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { hashPassword, verifyPassword, passwordProblem } from "../accounts/password";
import { signUp, signIn } from "../accounts/service";

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "CustomerSession","Customer" RESTART IDENTITY CASCADE`);
});

describe("password hashing", () => {
  it("verifies the right password only and never stores plaintext", async () => {
    const h = await hashPassword("correct horse battery");
    expect(h).not.toContain("correct horse");
    expect(await verifyPassword("correct horse battery", h)).toBe(true);
    expect(await verifyPassword("correct horse batter", h)).toBe(false);
    expect(await verifyPassword("x", "garbage")).toBe(false);
  });
  it("uses a fresh salt for each hash", async () => {
    expect(await hashPassword("same password here")).not.toBe(await hashPassword("same password here"));
  });
  it("enforces the password policy", () => {
    expect(passwordProblem("short")).toContain("10 characters");
    expect(passwordProblem("aaaaaaaaaaaaaa")).toContain("repetitive");
    expect(passwordProblem("a fine long passphrase")).toBeNull();
  });
});

describe("sign-up and sign-in", () => {
  it("creates an account and signs in with the right password", async () => {
    const r = await signUp(db, { email: "  Ash@Example.com ", password: "a fine long passphrase", name: "Ash" });
    expect(r.ok).toBe(true);
    expect((await db.customer.findUniqueOrThrow({ where: { email: "ash@example.com" } })).passwordHash).toBeTruthy();
    expect((await signIn(db, { email: "ASH@example.com", password: "a fine long passphrase" })).ok).toBe(true);
  });
  it("gives the same error for wrong password and unknown email", async () => {
    await signUp(db, { email: "a@example.com", password: "a fine long passphrase" });
    const wrong = await signIn(db, { email: "a@example.com", password: "nope nope nope" });
    const unknown = await signIn(db, { email: "b@example.com", password: "nope nope nope" });
    expect(wrong).toEqual(unknown);
    expect(wrong.ok).toBe(false);
  });
  it("refuses a second account for the same email", async () => {
    await signUp(db, { email: "a@example.com", password: "a fine long passphrase" });
    const again = await signUp(db, { email: "a@example.com", password: "another long passphrase" });
    expect(again).toMatchObject({ ok: false });
  });
  it("never lets sign-up set a password on an existing record (no takeover of a password-less customer)", async () => {
    const guest = await db.customer.create({ data: { email: "g@example.com" } });
    const r = await signUp(db, { email: "g@example.com", password: "attacker chosen passphrase" });
    expect(r).toMatchObject({ ok: false });
    expect((await db.customer.findUniqueOrThrow({ where: { id: guest.id } })).passwordHash).toBeNull();
  });
  it("rejects malformed email addresses", async () => {
    expect(await signUp(db, { email: "not-an-email", password: "a fine long passphrase" })).toMatchObject({ ok: false });
  });
});
