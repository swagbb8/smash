import { describe, expect, it } from "vitest";
import { CJClient } from "../supplier/cj/client";
import { CJAdapter, parseAging, toCents } from "../supplier/cj/adapter";
import { MockSupplier } from "../supplier/mock/adapter";
import { computeRetailPriceCents, estimateNetProfitCents } from "../commerce/pricing";
import { dedupeKey, evaluateEligibility, titleSimilarity } from "../commerce/catalog-rules";
import { canAcceptCheckout, canSubmitSupplierOrder, type ControlState } from "../commerce/controls";

const open: ControlState = {
  liveCheckoutEnabled: true,
  supplierOrdersEnabled: true,
  emergencyShutdown: false,
  dailySupplierSpendCapCents: 100_000,
  perOrderSupplierCapCents: 20_000,
};

function jsonRes(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("CJClient auth + throttle", () => {
  it("fetches a token once, sends CJ-Access-Token, and throttles to requestsPerSecond", async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    let clock = 0;
    const sleeps: number[] = [];
    const fetchImpl = async (url: string, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, headers });
      if (url.endsWith("/authentication/getAccessToken")) {
        return jsonRes({
          code: 200, result: true, data: {
            accessToken: "AT", refreshToken: "RT",
            accessTokenExpiryDate: new Date(Date.now() + 180 * 86400e3).toISOString(),
          },
        });
      }
      return jsonRes({ code: 200, result: true, data: { productList: [] } });
    };
    const client = new CJClient({
      apiKey: "k", requestsPerSecond: 2, fetchImpl,
      now: () => clock,
      sleep: async (ms) => { sleeps.push(ms); clock += ms; },
    });
    const adapter = new CJAdapter(client);
    await adapter.searchProducts({ keyword: "mug", page: 1, pageSize: 10 });
    await adapter.searchProducts({ keyword: "lamp", page: 1, pageSize: 10 });

    expect(calls[0].url).toMatch(/\/authentication\/getAccessToken$/);
    expect(calls.filter((c) => c.url.includes("getAccessToken")).length).toBe(1);
    const productCalls = calls.filter((c) => c.url.includes("/product/listV2"));
    expect(productCalls[0].headers["CJ-Access-Token"]).toBe("AT");
    expect(productCalls[0].url).toContain("keyWord=mug");
    expect(sleeps.length).toBeGreaterThan(0);
    expect(Math.max(...sleeps)).toBeLessThanOrEqual(500);
  });

  it("reads CJ's live response shapes (nested product list, inventoryNum on variants)", async () => {
    const token = { code: 200, result: true, data: { accessToken: "A", refreshToken: "R", accessTokenExpiryDate: new Date(Date.now() + 1e9).toISOString() } };
    const fetchImpl = async (url: string) => {
      if (url.includes("getAccessToken")) return jsonRes(token);
      if (url.includes("/product/listV2")) return jsonRes({ code: 200, result: true, data: { pageNumber: 1, totalRecords: 1, content: [{ productList: [{ id: "P1", nameEn: "Phone case", bigImage: "https://cf.example/a.jpg", sellPrice: "0.69 -- 4.12" }], keyWord: "phone case" }] } });
      return jsonRes({ code: 200, result: true, data: { pid: "P1", productNameEn: "Phone case", productImageSet: ["https://cf.example/a.jpg"], sellPrice: "2.65", variants: [{ vid: "V1", variantSku: "S1", variantNameEn: "Black", variantSellPrice: 2.65, variantWeight: 120, inventories: null, inventoryNum: 15 }] } });
    };
    const adapter = new CJAdapter(new CJClient({ apiKey: "k", fetchImpl, sleep: async () => {} }));
    const list = await adapter.searchProducts({ keyword: "phone case", page: 1, pageSize: 10 });
    expect(list).toEqual([expect.objectContaining({ externalId: "P1", title: "Phone case", sellPriceCents: 69 })]);
    const d = await adapter.getProduct("P1");
    expect(d?.variants[0]).toMatchObject({ externalVariantId: "V1", costCents: 265, stock: 15, weightGrams: 120 });
  });

  it("reads China-warehouse stock from getInventoryByPid when the product lookup has none", async () => {
    const token = { code: 200, result: true, data: { accessToken: "A", refreshToken: "R", accessTokenExpiryDate: new Date(Date.now() + 1e9).toISOString() } };
    const urls: string[] = [];
    const fetchImpl = async (url: string) => {
      urls.push(url);
      if (url.includes("getAccessToken")) return jsonRes(token);
      if (url.includes("getInventoryByPid")) return jsonRes({ code: 200, result: true, data: { variantInventories: [
        { vid: "V1", inventory: [{ countryCode: "CN", totalInventory: 5869 }, { countryCode: "US", totalInventory: 4 }] },
        { vid: "V2", inventory: [{ countryCode: "US", totalInventory: 9 }] },
      ] } });
      return jsonRes({ code: 200, result: true, data: { pid: "P2", productNameEn: "Shawl", productImageSet: [], sellPrice: "3.10", variants: [
        { vid: "V1", variantSellPrice: 3.1, inventories: null, inventoryNum: null },
        { vid: "V2", variantSellPrice: 3.1, inventories: null, inventoryNum: 0 },
      ] } });
    };
    const d = await new CJAdapter(new CJClient({ apiKey: "k", fetchImpl, sleep: async () => {} })).getProduct("P2");
    // Orders ship from CN, so only CN stock counts.
    expect(d?.variants.map((v) => v.stock)).toEqual([5869, 0]);
    expect(urls.some((u) => u.includes("/product/query") && !u.includes("countryCode"))).toBe(true);
    // An adapter limited to US counts US stock instead.
    const us = await new CJAdapter(new CJClient({ apiKey: "k", fetchImpl, sleep: async () => {} }), "US").getProduct("P2");
    expect(us?.variants.map((v) => v.stock)).toEqual([4, 9]);
  });

  it("surfaces CJ error envelopes as non-retryable SupplierError", async () => {
    const fetchImpl = async (url: string) =>
      url.includes("getAccessToken")
        ? jsonRes({ code: 200, result: true, data: { accessToken: "A", refreshToken: "R", accessTokenExpiryDate: new Date(Date.now() + 1e9).toISOString() } })
        : jsonRes({ code: 1600001, result: false, message: "bad vid", data: null });
    const client = new CJClient({ apiKey: "k", fetchImpl, sleep: async () => {} });
    await expect(new CJAdapter(client).getProduct("x")).rejects.toMatchObject({ retryable: false });
    await expect(client.post("/logistic/freightCalculate", {})).rejects.toMatchObject({ retryable: false });
  });

  it("treats a product CJ removed from shelves (1602002) as no longer available, so sync unpublishes it", async () => {
    const fetchImpl = async (url: string) =>
      url.includes("getAccessToken")
        ? jsonRes({ code: 200, result: true, data: { accessToken: "A", refreshToken: "R", accessTokenExpiryDate: new Date(Date.now() + 1e9).toISOString() } })
        : jsonRes({ code: 1602002, result: false, message: "Product has been removed from shelves, pid:x", data: null });
    await expect(new CJAdapter(new CJClient({ apiKey: "k", fetchImpl, sleep: async () => {} })).getProduct("x")).resolves.toBeNull();
  });

  it("marks HTTP 429 as retryable", async () => {
    const fetchImpl = async (url: string) =>
      url.includes("getAccessToken")
        ? jsonRes({ code: 200, result: true, data: { accessToken: "A", refreshToken: "R", accessTokenExpiryDate: new Date(Date.now() + 1e9).toISOString() } })
        : new Response("", { status: 429 });
    const client = new CJClient({ apiKey: "k", fetchImpl, sleep: async () => {} });
    await expect(client.get("/product/listV2")).rejects.toMatchObject({ retryable: true });
  });
});

describe("CJ parsing helpers", () => {
  it("converts price strings to cents and parses aging ranges", () => {
    expect(toCents("12.345")).toBe(1235);
    expect(toCents(undefined)).toBe(0);
    expect(parseAging("2-5")).toEqual([2, 5]);
    expect(parseAging(undefined)).toEqual([undefined, undefined]);
  });
});

describe("pricing", () => {
  it("computes a .99 retail price that clears the target margin after fees", () => {
    const input = {
      supplierCostCents: 1000, shippingCostCents: 400, targetMarginRate: 0.3,
      paymentFeeRate: 0.029, paymentFeeFixedCents: 30, overheadRate: 0.05,
    };
    const retail = computeRetailPriceCents(input);
    expect(retail % 100).toBe(99);
    const profit = estimateNetProfitCents({
      retailCents: retail, supplierCostCents: 1000, shippingCostCents: 400,
      paymentFeeRate: 0.029, paymentFeeFixedCents: 30,
    });
    expect(profit / retail).toBeGreaterThanOrEqual(0.3 - 0.01);
  });

  it("refuses impossible margins", () => {
    expect(() => computeRetailPriceCents({
      supplierCostCents: 1, shippingCostCents: 0, targetMarginRate: 0.9,
      paymentFeeRate: 0.05, paymentFeeFixedCents: 0, overheadRate: 0.1,
    })).toThrow();
  });
});

describe("eligibility and dedupe", () => {
  const base = {
    title: "Ceramic coffee mug 12oz", imageUrls: ["https://x/a.jpg"], stock: 50,
    costCents: 500, retailCents: 2499, minProfitCents: 500, netProfitCents: 1200, maxDeliveryDays: 21,
  };
  it("accepts a clean product", () => {
    expect(evaluateEligibility(base)).toEqual({ eligible: true });
  });
  it("excludes counterfeit, restricted, recalled, unlicensed and unprofitable items", () => {
    const r = evaluateEligibility({ ...base, title: "Replica Nike sneakers" });
    expect(r.eligible).toBe(false);
    const r2 = evaluateEligibility({ ...base, supplierRecalled: true, netProfitCents: 10 });
    expect(r2.eligible === false && r2.reasons).toEqual(expect.arrayContaining(["supplier or regulator flagged recall", "net profit below minimum"]));
    const r3 = evaluateEligibility({ ...base, title: "Vape pen starter kit" });
    expect(r3.eligible).toBe(false);
  });
  it("detects duplicates by normalised key and near-duplicate similarity", () => {
    expect(dedupeKey("The Ceramic Coffee Mug, 12oz!")).toBe(dedupeKey("Ceramic coffee mug 12oz"));
    expect(titleSimilarity("ceramic coffee mug 12oz", "ceramic coffee mug 12 oz")).toBeGreaterThan(0.6);
    expect(titleSimilarity("ceramic mug", "wireless earbuds")).toBe(0);
  });
});

describe("spend and shutdown gates", () => {
  it("blocks everything during emergency shutdown", () => {
    expect(canAcceptCheckout({ ...open, emergencyShutdown: true }, "test").allowed).toBe(false);
    expect(canSubmitSupplierOrder({ ...open, emergencyShutdown: true }, { orderCostCents: 100, spentTodayCents: 0, alreadySubmitted: false }).allowed).toBe(false);
  });
  it("requires owner authorisation for live checkout", () => {
    expect(canAcceptCheckout({ ...open, liveCheckoutEnabled: false }, "live").allowed).toBe(false);
    expect(canAcceptCheckout({ ...open, liveCheckoutEnabled: false }, "test").allowed).toBe(true);
  });
  it("enforces per-order and daily caps and denies with zero caps", () => {
    const ok = { orderCostCents: 5000, spentTodayCents: 0, alreadySubmitted: false };
    expect(canSubmitSupplierOrder(open, ok).allowed).toBe(true);
    expect(canSubmitSupplierOrder(open, { ...ok, orderCostCents: 25_000 }).allowed).toBe(false);
    expect(canSubmitSupplierOrder(open, { ...ok, spentTodayCents: 98_000 }).allowed).toBe(false);
    expect(canSubmitSupplierOrder({ ...open, perOrderSupplierCapCents: 0 }, ok).allowed).toBe(false);
  });
  it("blocks duplicate supplier submissions", () => {
    expect(canSubmitSupplierOrder(open, { orderCostCents: 100, spentTodayCents: 0, alreadySubmitted: true }).allowed).toBe(false);
  });
});

describe("mock supplier (sandbox)", () => {
  it("is idempotent on idempotencyKey and never double-submits", async () => {
    const s = new MockSupplier();
    const req = {
      idempotencyKey: "ORD1:mock", orderNumber: "ORD1",
      shipping: { countryCode: "US", province: "IL", city: "Wheaton", address: "1 Main", customerName: "T" },
      items: [{ externalVariantId: "v1", quantity: 1 }], shippingMethod: "Standard",
    };
    const a = await s.createOrder(req);
    const b = await s.createOrder(req);
    expect(a).toEqual(b);
    expect(s.submitted.size).toBe(1);
  });
  it("supports simulated failure then recovery", async () => {
    const s = new MockSupplier();
    s.failNextOrder = true;
    const req = {
      idempotencyKey: "ORD2:mock", orderNumber: "ORD2",
      shipping: { countryCode: "US", province: "IL", city: "X", address: "y", customerName: "z" },
      items: [{ externalVariantId: "v1", quantity: 1 }], shippingMethod: "Standard",
    };
    await expect(s.createOrder(req)).rejects.toMatchObject({ retryable: true });
    await expect(s.createOrder(req)).resolves.toMatchObject({ status: "CONFIRMED" });
  });
});
