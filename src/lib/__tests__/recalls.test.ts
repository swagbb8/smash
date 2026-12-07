// Recall monitoring tests. All feed data is RECORDED fixtures (src/lib/compliance/__fixtures__), captured from the real
// openFDA and CPSC endpoints on 2026-12-06 and trimmed. No test calls the network. Fixtures that are "Terminated" in the
// recording are copied with status "Ongoing" where a test needs an active recall; each such test says so.
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { cpscUrl, extractUpcs, openFdaUrl, parseCpsc, parseOpenFda, type FetchFn } from "../compliance/recalls/sources";
import { upcMatches } from "../compliance/recalls/match";
import { quarantineProduct, resolveRecallMatch, runRecallCheck } from "../compliance/recalls/job";
import { JOB_NAMES } from "../automation/cycle";
import { sellableProductWhere } from "../storefront/visibility";

const URL = process.env.TEST_DATABASE_URL ?? "postgresql://smash:smash_dev@localhost:5432/smash_market_test?schema=public";
const db = new PrismaClient({ datasources: { db: { url: URL } } });
const fx = (n: string) => JSON.parse(readFileSync(path.join(__dirname, "../compliance/__fixtures__", n), "utf8"));
const food = fx("openfda-food-enforcement.json");
const drug = fx("openfda-drug-enforcement.json");
const device = fx("openfda-device-enforcement.json");
const cpsc = fx("cpsc-recalls.json");

const NOW = new Date("2026-12-06T12:00:00Z");

function feedFetch(map: Record<string, unknown | { status: number }>): FetchFn & { calls: string[] } {
  const calls: string[] = [];
  const fn = (async (url: string) => {
    calls.push(url);
    const key = Object.keys(map).find((k) => url.includes(k));
    const v = key ? map[key] : { status: 404 };
    const status = (v as { status?: number })?.status;
    if (typeof status === "number" && Object.keys(v as object).length === 1) return { status, ok: status < 400, json: async () => ({ error: { code: "NOT_FOUND" } }) };
    return { status: 200, ok: true, json: async () => v };
  }) as FetchFn & { calls: string[] };
  fn.calls = calls;
  return fn;
}
const active = (body: typeof food) => ({ ...body, results: body.results.map((r: Record<string, unknown>) => ({ ...r, status: "Ongoing" })) });

beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "OrderEvent","SupplierOrder","OrderItem","Order","CartItem","Cart","WishlistItem","Review","SupplierVariant","SupplierListing","Variant","Product","Category","RecallNotice","ComplianceNotice","SupplierReliability","Supplier","ControlSettings","AuditLog","Refund","Customer" RESTART IDENTITY CASCADE`);
});

async function product(title: string, extra: Record<string, unknown> = {}) {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const brand = (extra.brand as string | undefined) ?? null;
  const cat = await db.category.upsert({ where: { slug: "tools" }, update: {}, create: { slug: "tools", name: "Tools" } });
  return db.product.create({
    data: { slug, title, brand, categoryId: cat.id, brandKey: brand ? brand.toLowerCase().replace(/[^a-z0-9]+/g, "") : null, dedupeKey: slug, published: true, imageUrls: ["https://x/y.jpg"], ...extra },
  });
}

describe("feed parsing (recorded responses)", () => {
  it("builds the documented URLs", () => {
    expect(openFdaUrl("OPENFDA_FOOD", new Date("2026-01-02"), new Date("2026-03-04"), 100, 100)).toBe("https://api.fda.gov/food/enforcement.json?search=report_date:[20260102+TO+20260304]&limit=100&skip=100");
    expect(openFdaUrl("OPENFDA_DRUG", NOW, NOW, 0, 5)).toContain("api.fda.gov/drug/enforcement.json");
    expect(openFdaUrl("OPENFDA_DEVICE", NOW, NOW, 0, 5)).toContain("api.fda.gov/device/enforcement.json");
    expect(cpscUrl(new Date("2026-11-01"))).toBe("https://www.saferproducts.gov/RestWebServices/Recall?format=json&RecallDateStart=2026-11-01");
  });
  it("normalises openFDA food, drug and device enforcement records", () => {
    const f = parseOpenFda("OPENFDA_FOOD", food);
    expect(f).toHaveLength(3);
    expect(f[0]).toMatchObject({ source: "OPENFDA_FOOD", externalId: "F-0206-2025", firm: "Treehouse Foods", status: "Terminated", classification: "Class II" });
    expect(f[0].recalledAt?.toISOString()).toBe("2024-12-04T00:00:00.000Z");
    expect(f[0].upcs).toEqual(expect.arrayContaining(["085239343029", "041220708413"]));
    expect(parseOpenFda("OPENFDA_DRUG", drug).map((n) => n.externalId)).toContain("D-0038-2025");
    expect(parseOpenFda("OPENFDA_DEVICE", device).map((n) => n.externalId)).toContain("Z-0488-2025");
  });
  it("normalises CPSC recalls", () => {
    const n = parseCpsc(cpsc);
    expect(n).toHaveLength(4);
    expect(n[0]).toMatchObject({ source: "CPSC", externalId: "27116", firm: "Fantasia Trading LLC, of Ontario, Canada" });
    expect(n[0].title).toContain("AnkerWork");
    expect(n[0].productText).toContain("AnkerWork S500 Portable Conference Speakers");
    expect(n[0].reason).toContain("overheat");
  });
  it("tolerates empty and malformed bodies", () => {
    expect(parseOpenFda("OPENFDA_FOOD", {})).toEqual([]);
    expect(parseOpenFda("OPENFDA_FOOD", null)).toEqual([]);
    expect(parseCpsc({ not: "a list" })).toEqual([]);
  });
  it("extracts and compares UPCs, including partial UPC-A in recall text", () => {
    expect(extractUpcs("Item 1, UPC 77343 19271, 8/12oz case. UPC: 0-12345-67890-5")).toEqual(expect.arrayContaining(["7734319271", "012345678905"]));
    expect(upcMatches("077343192714", "7734319271")).toBe(true);
    expect(upcMatches("085239343029", "085239343029")).toBe(true);
    expect(upcMatches("085239343029", "041220708413")).toBe(false);
    expect(upcMatches("1234567", "1234567")).toBe(false);
  });
});

describe("recall job", () => {
  const feeds = () => feedFetch({
    "food/enforcement": active(food), "drug/enforcement": { status: 404 }, "device/enforcement": device, "saferproducts.gov": cpsc,
  });

  it("matches by UPC, quarantines, takes the product off sale, and notifies the owner", async () => {
    const p = await product("Good and Gather Mini Waffles 9oz", { upc: "085239343029", brand: "Good & Gather" });
    const other = await product("Unrelated Steel Pliers", { brand: "Acme" });
    const report = await runRecallCheck(db, { fetchFn: feeds(), now: NOW });
    expect(report.errors).toEqual([]);
    expect(report.fetched).toMatchObject({ OPENFDA_FOOD: 3, OPENFDA_DEVICE: 3, CPSC: 4, OPENFDA_DRUG: 0 });
    expect(report.quarantined).toBeGreaterThanOrEqual(1);
    const after = await db.product.findUniqueOrThrow({ where: { id: p.id } });
    expect(after).toMatchObject({ complianceStatus: "QUARANTINED", published: false });
    expect(after.quarantineReason).toContain("F-0206-2025");
    expect(await db.product.count({ where: { id: p.id, ...sellableProductWhere() } })).toBe(0);
    expect((await db.product.findUniqueOrThrow({ where: { id: other.id } })).complianceStatus).toBe("CLEARED");
    const m = await db.recallMatch.findFirstOrThrow({ where: { productId: p.id } });
    expect(m).toMatchObject({ status: "QUARANTINED", confidence: "HIGH" });
    expect(m.matchedOn).toContain("UPC");
    const notice = await db.complianceNotice.findFirstOrThrow({ where: { kind: "RECALL_QUARANTINE" } });
    expect(notice.title).toContain("Mini Waffles");
    expect(notice.readAt).toBeNull();
    expect(await db.auditLog.count({ where: { action: "recall.quarantine" } })).toBeGreaterThanOrEqual(1);
    expect((await db.complianceCase.findFirstOrThrow({ where: { productId: p.id, kind: "RECALL" } })).status).toBe("OPEN");
  });

  it("matches CPSC recalls by brand and product name, and does not quarantine on brand alone", async () => {
    const speaker = await product("Anker AnkerWork S500 Conference Speaker", { brand: "AnkerWork" });
    const brandOnly = await product("AnkerWork Desk Mat", { brand: "AnkerWork" });
    const chair = await product("Harppa 4-in-1 Convertible High Chair", { brand: "Harppa" });
    await runRecallCheck(db, { fetchFn: feeds(), now: NOW });
    expect((await db.product.findUniqueOrThrow({ where: { id: speaker.id } })).complianceStatus).toBe("QUARANTINED");
    expect((await db.product.findUniqueOrThrow({ where: { id: chair.id } })).complianceStatus).toBe("QUARANTINED");
    const weak = await db.product.findUniqueOrThrow({ where: { id: brandOnly.id } });
    expect(weak.complianceStatus).toBe("CLEARED");
    const m = await db.recallMatch.findFirstOrThrow({ where: { productId: brandOnly.id } });
    expect(m).toMatchObject({ status: "POSSIBLE", confidence: "LOW" });
    expect(await db.complianceNotice.count({ where: { kind: "RECALL_POSSIBLE" } })).toBe(1);
  });

  it("matches by product title alone when it is a strong match", async () => {
    const p = await product("LeMieux Junior Vector Balance Stirrups");
    await runRecallCheck(db, { fetchFn: feeds(), now: NOW });
    const after = await db.product.findUniqueOrThrow({ where: { id: p.id } });
    expect(after.complianceStatus).toBe("QUARANTINED");
    expect((await db.recallMatch.findFirstOrThrow({ where: { productId: p.id } })).matchedOn).toEqual(["TITLE"]);
  });

  it("stores terminated FDA recalls but does not quarantine on them", async () => {
    const p = await product("Good and Gather Mini Waffles 9oz", { upc: "085239343029" });
    await runRecallCheck(db, { fetchFn: feedFetch({ "food/enforcement": food, "drug/": { status: 404 }, "device/": { status: 404 }, "saferproducts": [] }), now: NOW });
    expect(await db.recallNotice.count({ where: { source: "OPENFDA_FOOD" } })).toBe(3);
    expect((await db.product.findUniqueOrThrow({ where: { id: p.id } })).complianceStatus).toBe("CLEARED");
    expect(await db.recallMatch.count()).toBe(0);
  });

  it("is idempotent: a second run adds no duplicate notices, matches or alerts", async () => {
    await product("Good and Gather Mini Waffles 9oz", { upc: "085239343029" });
    await runRecallCheck(db, { fetchFn: feeds(), now: NOW });
    const counts = async () => [await db.recallNotice.count(), await db.recallMatch.count(), await db.complianceNotice.count({ where: { kind: "RECALL_QUARANTINE" } })];
    const first = await counts();
    const r2 = await runRecallCheck(db, { fetchFn: feeds(), now: new Date(NOW.getTime() + 3600_000) });
    expect(r2.newNotices).toBe(0);
    expect(await counts()).toEqual(first);
  });

  it("isolates a failing feed, alerts the owner, and re-reads that window next time", async () => {
    const failing: FetchFn = async (url) => {
      if (url.includes("saferproducts")) return { status: 503, ok: false, json: async () => ({}) };
      return { status: 404, ok: false, json: async () => ({ error: { code: "NOT_FOUND" } }) };
    };
    const r = await runRecallCheck(db, { fetchFn: failing, now: NOW });
    expect(r.errors).toEqual(["CPSC: CPSC returned HTTP 503"]);
    expect(await db.complianceNotice.count({ where: { kind: "RECALL_FEED_ERROR" } })).toBe(1);
    const run = await db.auditLog.findFirstOrThrow({ where: { action: "recalls.run" } });
    expect((run.detail as { failed?: boolean }).failed).toBe(true);
    const seen = feedFetch({ "food/": { status: 404 }, "drug/": { status: 404 }, "device/": { status: 404 }, "saferproducts": [] });
    await runRecallCheck(db, { fetchFn: seen, now: new Date(NOW.getTime() + 86_400_000) });
    // The window did not advance after the failed run, so it still starts at the 90-day lookback.
    expect(seen.calls.find((u) => u.includes("api.fda.gov/food"))).toContain("report_date:[20260908");
  });

  it("sends the key as basic-auth, not in the URL, and pages through results", async () => {
    const seen: { url: string; auth?: string }[] = [];
    const page = { meta: { results: { total: 3 } }, results: food.results };
    const fetchFn: FetchFn = async (url, init) => { seen.push({ url, auth: init?.headers?.Authorization }); return url.includes("food/") ? { status: 200, ok: true, json: async () => page } : { status: 404, ok: false, json: async () => ({}) }; };
    await runRecallCheck(db, { fetchFn, now: NOW, apiKey: "SECRETKEY", sources: ["OPENFDA_FOOD"] });
    expect(seen).toHaveLength(1);
    expect(seen[0].url).not.toContain("SECRETKEY");
    expect(seen[0].auth).toBe(`Basic ${Buffer.from("SECRETKEY:").toString("base64")}`);
  });

  it("holds paid orders that contain a newly quarantined product", async () => {
    const p = await product("Good and Gather Mini Waffles 9oz", { upc: "085239343029" });
    const v = await db.variant.create({ data: { productId: p.id, sku: "W-1", optionLabel: "Std", priceCents: 500 } });
    const o = await db.order.create({ data: { number: "R-1", email: "a@b.co", status: "PAID", subtotalCents: 500, totalCents: 500, shippingAddress: {}, items: { create: [{ variantId: v.id, productId: p.id, quantity: 1, unitPriceCents: 500 }] } } });
    await runRecallCheck(db, { fetchFn: feeds(), now: NOW });
    expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("ON_HOLD");
  });

  it("owner can dismiss a false positive (releases the product) or confirm a match (stays blocked)", async () => {
    const p = await product("Good and Gather Mini Waffles 9oz", { upc: "085239343029", brand: "Good & Gather" });
    await db.supplierListing.create({ data: { supplier: { create: { code: "s", name: "S" } }, product: { connect: { id: p.id } }, externalId: "x", status: "PUBLISHED" } });
    await runRecallCheck(db, { fetchFn: feeds(), now: NOW });
    const m = await db.recallMatch.findFirstOrThrow({ where: { productId: p.id } });
    await expect(resolveRecallMatch(db, m.id, "DISMISS", "no")).rejects.toThrow();
    const out = await resolveRecallMatch(db, m.id, "DISMISS", "Checked lot codes: our lot is not in the notice");
    expect(out.released).toBe(true);
    const back = await db.product.findUniqueOrThrow({ where: { id: p.id } });
    expect(back).toMatchObject({ complianceStatus: "CLEARED", published: true, quarantinedAt: null });
    expect(await db.auditLog.count({ where: { action: "recall.dismiss" } })).toBe(1);
    // A later run does not re-quarantine a dismissed match.
    await runRecallCheck(db, { fetchFn: feeds(), now: new Date(NOW.getTime() + 3600_000) });
    expect((await db.product.findUniqueOrThrow({ where: { id: p.id } })).complianceStatus).toBe("CLEARED");

    const q = await product("Convertible High Chair Harppa", { brand: "Harppa" });
    await runRecallCheck(db, { fetchFn: feeds(), now: new Date(NOW.getTime() + 7200_000) });
    const m2 = await db.recallMatch.findFirstOrThrow({ where: { productId: q.id, status: "QUARANTINED" } });
    const c = await resolveRecallMatch(db, m2.id, "CONFIRM", "Same model; stop selling it");
    expect(c.released).toBe(false);
    expect((await db.product.findUniqueOrThrow({ where: { id: q.id } })).complianceStatus).toBe("QUARANTINED");
  });

  it("a quarantined product stays quarantined through a compliance re-check (sync, import)", async () => {
    const p = await product("Some Item", { brand: "Acme" });
    await db.recallNotice.create({ data: { source: "CPSC", externalId: "1", title: "Acme recall", productText: "Some Item" } });
    const n = await db.recallNotice.findFirstOrThrow();
    await quarantineProduct(db, p.id, n, ["TITLE"], "HIGH");
    const { refreshProductCompliance } = await import("../compliance/evaluate");
    expect((await refreshProductCompliance(db, p.id)).status).toBe("QUARANTINED");
  });

  it("is registered as a worker job and cron mode", () => {
    expect(JOB_NAMES).toContain("recalls");
  });
});
