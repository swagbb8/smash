import { describe, expect, it } from "vitest";
import { priceLabel, readShopParams, shopHref } from "../storefront/shop-params";

const from = (o: Record<string, string>) => readShopParams((k) => o[k]);

describe("shop params", () => {
  it("drops bad values and keeps good ones", () => {
    expect(from({ sort: "hack", min: "abc", max: "25", q: "  lamp " })).toEqual({ q: "lamp", category: undefined, sort: "trending", min: undefined, max: "25" });
    expect(from({ sort: "discount", min: "10.5" }).sort).toBe("discount");
  });
  it("builds short links and toggles filters", () => {
    const p = from({ q: "lamp", sort: "newest", max: "25" });
    expect(shopHref(p)).toBe("/shop?q=lamp&sort=newest&max=25");
    expect(shopHref(p, { max: undefined })).toBe("/shop?q=lamp&sort=newest");
    expect(shopHref(p, { sort: "trending" })).toBe("/shop?q=lamp&max=25");
    expect(shopHref(from({}))).toBe("/shop");
  });
  it("labels price ranges in words", () => {
    expect(priceLabel(undefined, "10")).toBe("Under $10");
    expect(priceLabel("10", "25")).toBe("$10 to $25");
    expect(priceLabel("100", undefined)).toBe("$100 and up");
    expect(priceLabel()).toBeNull();
  });
});
