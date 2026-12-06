import { describe, expect, it } from "vitest";
import { checkFeedUrl, isPublicAddress, enforceSize } from "../supplier/feed/safe-fetch";
import { xmlRecords, parseXmlTree, XmlError } from "../supplier/feed/xml";
import { parseFeed, rowsToProducts, GenericFeedAdapter } from "../supplier/feed/adapter";

describe("feed URL and address safety", () => {
  it("accepts a public HTTPS URL", () => {
    expect(checkFeedUrl("https://feeds.example.com/a.csv").hostname).toBe("feeds.example.com");
  });
  it.each([
    ["http://feeds.example.com/a.csv", "HTTPS"],
    ["https://user:pw@feeds.example.com/a.csv", "credentials"],
    ["https://feeds.example.com:8443/a.csv", "default HTTPS port"],
    ["https://localhost/a.csv", "not allowed"],
    ["https://169.254.169.254/latest/meta-data", "not public"],
    ["https://127.0.0.1/a.csv", "not public"],
    ["https://[::1]/a.csv", "not public"],
    ["https://10.1.2.3/a.csv", "not public"],
    ["https://192.168.1.10/a.csv", "not public"],
    ["not a url", "not a valid URL"],
  ])("rejects %s", (url, reason) => {
    expect(() => checkFeedUrl(url)).toThrow(reason);
  });
  it("classifies addresses", () => {
    expect(isPublicAddress("8.8.8.8")).toBe(true);
    expect(isPublicAddress("172.16.0.1")).toBe(false);
    expect(isPublicAddress("172.32.0.1")).toBe(true);
    expect(isPublicAddress("::ffff:10.0.0.1")).toBe(false);
    expect(isPublicAddress("2606:4700::1111")).toBe(true);
    expect(isPublicAddress("fd00::1")).toBe(false);
  });
  it("enforces the size limit", () => {
    expect(enforceSize([], 10, 100)).toBe(10);
    expect(() => enforceSize([], 101, 100)).toThrow("limit");
  });
  it("refuses to build an adapter on an unsafe URL", () => {
    expect(() => new GenericFeedAdapter("f", "F", "https://10.0.0.5/x.csv", { format: "csv", idField: "id", titleField: "t", priceField: "p", stockField: "s" })).toThrow("not public");
  });
});

describe("restricted XML reader", () => {
  const xml = `<?xml version="1.0"?>
<catalog>
  <item><sku>X-1</sku><name>Mug &amp; Lid</name><cost>3.50</cost><qty>4</qty></item>
  <item><sku>X-2</sku><name><![CDATA[Cable <fast>]]></name><cost>9</cost><qty>0</qty></item>
</catalog>`;
  it("reads repeated items into records with entity and CDATA decoding", () => {
    const rows = xmlRecords(xml, "item");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ sku: "X-1", name: "Mug & Lid", cost: "3.50", qty: "4" });
    expect(rows[1].name).toBe("Cable <fast>");
  });
  it("works through the generic feed parser and mapping", () => {
    const m = { format: "xml" as const, listField: "item", idField: "sku", titleField: "name", priceField: "cost", stockField: "qty" };
    const { products, skipped } = rowsToProducts(parseFeed(xml, m), m);
    expect(products.map((p) => p.externalId)).toEqual(["X-1", "X-2"]);
    expect(skipped).toBe(0);
  });
  it("rejects entity-expansion and external entity declarations", () => {
    const bomb = `<!DOCTYPE x [<!ENTITY a "aaaa">]><catalog><item><sku>&a;</sku></item></catalog>`;
    expect(() => parseXmlTree(bomb)).toThrow(XmlError);
  });
  it("rejects malformed and mismatched markup", () => {
    expect(() => parseXmlTree("<a><b></a>")).toThrow(XmlError);
    expect(() => parseXmlTree("<a>")).toThrow(XmlError);
    expect(() => parseXmlTree("<a></a>junk<")).toThrow(XmlError);
  });
  it("rejects unknown named entities", () => {
    expect(() => parseXmlTree("<a>&nbsp;</a>")).toThrow("unknown entity");
  });
});
