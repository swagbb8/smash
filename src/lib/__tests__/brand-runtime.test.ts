import { describe, it, expect, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";
import { brand, setRuntimeBrand } from "@/config/brand";
import { refreshBrand } from "@/lib/ops/brand-runtime";
import { saveIdentity } from "@/lib/ops/setup";

const url = process.env.TEST_DATABASE_URL;
const db = url ? new PrismaClient({ datasources: { db: { url } } }) : null;

describe.skipIf(!db)("store identity from the setup wizard", () => {
  afterAll(async () => { await db!.setupSetting.deleteMany({ where: { key: "identity" } }); setRuntimeBrand({}); await db!.$disconnect(); });
  it("saving the identity changes the store name and support email at runtime", async () => {
    await saveIdentity(db!, { legalName: "Ash Co LLC", brandName: "Ash Market", supportEmail: "help@ash.example", address: "100 Main Street, Wheaton, IL 60187", country: "US" });
    expect(brand.name).toBe("Ash Market");
    expect(brand.logoText).toBe("Ash Market");
    expect(brand.supportEmail).toBe("help@ash.example");
    await db!.setupSetting.deleteMany({ where: { key: "identity" } });
    await refreshBrand(db!, true);
    expect(brand.name).toBe(process.env.NEXT_PUBLIC_BRAND_NAME ?? "SMASH");
  });
});
