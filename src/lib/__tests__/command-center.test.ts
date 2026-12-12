import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { commandCenter } from "../admin/command-center";

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "AutomationAlert","SupplierOrder","Order","Supplier","AutomationSettings","ControlSettings","DiscoveryCursor" RESTART IDENTITY CASCADE`);
});

describe("owner command center", () => {
  it("lists only the actions that really need the owner, with direct links", async () => {
    await db.supplier.create({ data: { code: "cj", name: "CJ", kind: "API", connectionStatus: "CONNECTED", enabled: true, walletCents: 500 } });
    let c = await commandCenter(db);
    expect(c.actions.map((a) => a.id)).toEqual(expect.arrayContaining(["github", "wallet"]));
    expect(c.actions.find((a) => a.id === "github")!.href).toBe("https://github.com/swagbb8/smash/settings/secrets/actions/new");
    expect(c.suppliers).toMatchObject({ all: 1, connected: 1 });

    await db.discoveryCursor.create({ data: { supplier: "cj", keyword: "category:x", nextPage: 2 } });
    await db.supplier.update({ where: { code: "cj" }, data: { walletCents: 50_000 } });
    c = await commandCenter(db);
    expect(c.actions.map((a) => a.id)).not.toContain("github");
    expect(c.actions.map((a) => a.id)).not.toContain("wallet");
    expect(c.nightlyRanAt).not.toBeNull();
  });
});
