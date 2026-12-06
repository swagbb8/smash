import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { decryptJson, encryptJson, maskedPreview } from "../security/secrets";
import { parseCsv, rowsToProducts, GenericFeedAdapter, parseFeed } from "../supplier/feed/adapter";
import { saveCredentials, testConnection, setEnabled, runImport, connectionViews, setAutoSync } from "../supplier/connections";

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "WebhookEvent","OrderEvent","SupplierOrder","OrderItem","Order","SupplierVariant","SupplierListing","Variant","Product","Category","SupplierReliability","Supplier","AuditLog" RESTART IDENTITY CASCADE`);
});

const FEED_CSV = [
  "sku,name,cost,qty,image,weight_g,recalled",
  "A1,\"Yoga mat, 6mm\",12.50,40,https://img.example.com/a1.jpg,900,0",
  "A2,Resistance band,4.00,0,https://img.example.com/a2.jpg,120,0",
  "A3,Bad row,,10,,,0",
  "A4,Protein bar box,22.00,15,https://img.example.com/a4.jpg,1400,1",
].join("\n");
const MAPPING = JSON.stringify({ format: "csv", idField: "sku", titleField: "name", priceField: "cost", stockField: "qty", imageField: "image", weightField: "weight_g", recalledField: "recalled" });

function feedFetch(body: string) {
  return (async () => new Response(body, { status: 200 })) as unknown as typeof fetch;
}

describe("secret envelope", () => {
  it("round-trips, tags tampering, and masks previews", () => {
    const env = encryptJson({ apiKey: "sk-live-abcdef123456" });
    expect(env).not.toContain("abcdef");
    expect(decryptJson(env).apiKey).toBe("sk-live-abcdef123456");
    expect(() => decryptJson(env.slice(0, -4) + "AAAA")).toThrow();
    expect(maskedPreview({ apiKey: "sk-live-abcdef123456" }).apiKey).toBe("••••3456");
  });
});

describe("feed parsing", () => {
  it("parses quoted CSV and maps rows, skipping invalid and flagging recalled items", () => {
    expect(parseCsv(FEED_CSV)[0].name).toBe("Yoga mat, 6mm");
    const { products, skipped } = rowsToProducts(parseFeed(FEED_CSV, JSON.parse(MAPPING)), JSON.parse(MAPPING));
    expect(skipped).toBe(1);
    expect(products).toHaveLength(3);
    expect(products.find((p) => p.externalId === "A4")!.recalled).toBe(true);
    expect(products[0].variants[0].costCents).toBe(1250);
  });
  it("parses JSON feeds at a nested list path", () => {
    const m = { format: "json", listField: "data.items", idField: "id", titleField: "t", priceField: "p", stockField: "s" } as const;
    const json = JSON.stringify({ data: { items: [{ id: 1, t: "Mug", p: 3.5, s: 9 }] } });
    const { products } = rowsToProducts(parseFeed(json, m as never), m as never);
    expect(products[0]).toMatchObject({ externalId: "1", title: "Mug" });
  });
  it("refuses non-HTTPS feed URLs", () => {
    expect(() => new GenericFeedAdapter("feed", "F", "http://x.example.com/f.csv", JSON.parse(MAPPING))).toThrow("HTTPS");
  });
});

describe("connection center (database-backed)", () => {
  it("stores credentials encrypted, never in plaintext, and keeps blank fields unchanged", async () => {
    await saveCredentials(db, "feed", { feedUrl: "https://feeds.example.com/a.csv", feedMapping: MAPPING });
    const row = await db.supplier.findUniqueOrThrow({ where: { code: "feed" } });
    expect(row.encryptedCredentials).not.toContain("feeds.example.com");
    await saveCredentials(db, "feed", { feedUrl: "", feedMapping: MAPPING });
    const views = await connectionViews(db);
    const feed = views.find((v) => v.code === "feed")!;
    expect(feed.credentials.find((c) => c.key === "feedUrl")!.saved).toBe(true);
    await saveCredentials(db, "feed", { authHeader: "Bearer TOPSECRET-9999" });
    const after = await connectionViews(db);
    expect(JSON.stringify(after)).not.toContain("TOPSECRET");
    expect(after.find((v) => v.code === "feed")!.credentials.find((c) => c.key === "authHeader")!.preview).toBe("••••9999");
  });

  it("requires a successful connection test before the supplier can be enabled", async () => {
    await saveCredentials(db, "feed", { feedUrl: "https://feeds.example.com/a.csv", feedMapping: MAPPING });
    await expect(setEnabled(db, "feed", true)).rejects.toThrow("connection test");
    const r = await testConnection(db, "feed", feedFetch(FEED_CSV));
    expect(r.ok).toBe(true);
    await setEnabled(db, "feed", true);
    expect((await db.supplier.findUniqueOrThrow({ where: { code: "feed" } })).enabled).toBe(true);
  });

  it("marks a failing feed as ERROR and disables it", async () => {
    await saveCredentials(db, "feed", { feedUrl: "https://feeds.example.com/a.csv", feedMapping: MAPPING });
    await testConnection(db, "feed", feedFetch(FEED_CSV));
    await setEnabled(db, "feed", true);
    const bad = (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch;
    const r = await testConnection(db, "feed", bad);
    expect(r.ok).toBe(false);
    const row = await db.supplier.findUniqueOrThrow({ where: { code: "feed" } });
    expect(row.connectionStatus).toBe("ERROR");
    expect(row.enabled).toBe(false);
  });

  it("reports planned suppliers as untestable instead of pretending to connect", async () => {
    await saveCredentials(db, "printful", { token: "pf_token_1234" });
    const r = await testConnection(db, "printful");
    expect(r.ok).toBe(false);
    expect(r.message).toContain("No adapter");
  });

  it("imports a connected feed into listings, excludes unsafe rows, and records the summary", async () => {
    await saveCredentials(db, "feed", { feedUrl: "https://feeds.example.com/a.csv", feedMapping: MAPPING });
    await testConnection(db, "feed", feedFetch(FEED_CSV));
    await setEnabled(db, "feed", true);
    const report = await runImport(db, "feed", feedFetch(FEED_CSV));
    expect(report.scanned).toBe(3);
    const row = await db.supplier.findUniqueOrThrow({ where: { code: "feed" } });
    expect(row.lastImportSummary).toContain("published");
    expect(row.availableProductCount).toBeGreaterThan(0);
    // The recalled item must never be published.
    const recalled = await db.supplierListing.findFirst({ where: { externalId: "A4", supplierId: row.id } });
    expect(recalled?.status).toBe("EXCLUDED");
  });

  it("refuses import for disabled suppliers and validates sync intervals", async () => {
    await saveCredentials(db, "feed", { feedUrl: "https://feeds.example.com/a.csv", feedMapping: MAPPING });
    await expect(runImport(db, "feed", feedFetch(FEED_CSV))).rejects.toThrow("enable");
    await expect(setAutoSync(db, "feed", 7)).rejects.toThrow("unsupported");
    await setAutoSync(db, "feed", 60);
    expect((await db.supplier.findUniqueOrThrow({ where: { code: "feed" } })).autoSyncMinutes).toBe(60);
  });

  it("rejects credentials for suppliers that take none and missing required fields", async () => {
    await expect(saveCredentials(db, "mock", { x: "1" })).rejects.toThrow("no credentials");
    await expect(saveCredentials(db, "cj", { apiKey: "" })).rejects.toThrow("required");
  });
});
