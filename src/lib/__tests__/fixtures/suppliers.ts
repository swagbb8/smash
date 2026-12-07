// Fixtures TRANSCRIBED from the suppliers' official documentation / OpenAPI examples (field names and shapes follow the specs).
// They are NOT captured from live APIs. Tests using them prove our parsing and request building, not live behaviour.

export interface Call { method: string; url: URL; body: unknown; headers: Record<string, string> }
export type Reply = { status?: number; body?: unknown; headers?: Record<string, string> } | ((c: Call) => Reply);

/** Scripted fetch: routes are matched in order by "METHOD /path" prefix; each reply is used for every match unless an array (consumed in order). */
export function scriptedFetch(routes: [string, Reply | Reply[]][]) {
  const calls: Call[] = [];
  const fn = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const method = init?.method ?? "GET";
    const call: Call = { method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined, headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)) };
    calls.push(call);
    const key = `${method} ${url.pathname}`;
    for (const [pattern, reply] of routes) {
      if (!(pattern.endsWith("$") ? key === pattern.slice(0, -1) : key.startsWith(pattern))) continue;
      const picked: Reply = Array.isArray(reply) ? (reply.length > 1 ? reply.shift()! : reply[0]) : reply;
      const r = (typeof picked === "function" ? picked(call) : picked) as Exclude<Reply, (c: Call) => Reply>;
      return new Response(r.body === undefined ? null : typeof r.body === "string" ? r.body : JSON.stringify(r.body), { status: r.status ?? 200, headers: r.headers });
    }
    return new Response(JSON.stringify({ message: `no fixture for ${key}` }), { status: 404 });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

export const noSleep = async () => {};

// ---- Printful (developers.printful.com) ----
export const printful = {
  list: { code: 200, paging: { total: 2, offset: 0, limit: 1 }, result: [{ id: 13, external_id: "4235234213", name: "Cotton Tee", variants: 2, synced: 2, thumbnail_url: "https://files.cdn.printful.com/t.png", is_ignored: false }] },
  list2: { code: 200, paging: { total: 2, offset: 1, limit: 1 }, result: [{ id: 14, name: "Mug", variants: 1, synced: 1, thumbnail_url: "https://files.cdn.printful.com/m.png" }] },
  product13: { code: 200, result: { sync_product: { id: 13, name: "Cotton Tee", variants: 2, synced: 2, thumbnail_url: "https://files.cdn.printful.com/t.png" }, sync_variants: [
    { id: 10, sync_product_id: 13, name: "Cotton Tee (White / S)", variant_id: 3001, retail_price: "29.99", currency: "USD", sku: "SKU1", product: { variant_id: 3001, product_id: 71, image: "https://files.cdn.printful.com/p1.jpg" }, size: "S", color: "White" },
    { id: 11, sync_product_id: 13, name: "Cotton Tee (White / M)", variant_id: 3002, retail_price: "29.99", currency: "USD", product: { variant_id: 3002, product_id: 71 }, size: "M", color: "White" },
  ] } },
  product14: { code: 200, result: { sync_product: { id: 14, name: "Mug", variants: 1, synced: 1 }, sync_variants: [{ id: 20, sync_product_id: 14, name: "Mug", variant_id: 1320, retail_price: "15.00", product: { variant_id: 1320, product_id: 19 } }] } },
  catalog71: { code: 200, result: { product: { id: 71, description: "Soft jersey tee", type_name: "T-SHIRT", origin_country: "Nicaragua", is_discontinued: false }, variants: [{ id: 3001, product_id: 71, price: "9.85", in_stock: true }, { id: 3002, product_id: 71, price: "9.85", in_stock: false }] } },
  catalog19: { code: 200, result: { product: { id: 19, description: "White mug", type_name: "MUG" }, variants: [{ id: 1320, product_id: 19, price: "6.10", in_stock: true }] } },
  rates: { code: 200, result: [{ id: "STANDARD", name: "Flat Rate", rate: "4.99", currency: "USD", minDeliveryDays: 4, maxDeliveryDays: 7 }] },
  order: { code: 200, result: { id: 777, external_id: "ORD-1:printful", status: "draft", costs: { total: "16.84", currency: "USD" } } },
  shippedOrder: { code: 200, result: { id: 777, status: "fulfilled", shipments: [{ carrier: "FEDEX", service: "SmartPost", tracking_number: "TRK123", tracking_url: "https://t", shipped_at: 1588716060 }], updated: 1588716060 } },
  notFound: { code: 404, result: "Not Found", error: { reason: "NotFound", message: "Not Found" } },
  unauthorized: { code: 401, result: "Unauthorized", error: { reason: "Unauthorized", message: "The access token provided is invalid." } },
};

// ---- Printify (developers.printify.com/openapi.json) ----
export const printify = {
  shops: [{ id: 5432, title: "My Shop", sales_channel: "custom_integration" }],
  products1: { current_page: 1, last_page: 2, total: 2, data: [{ id: "pA", title: "Hoodie", description: "<p>Warm &amp; soft</p>", tags: ["Hoodie"], visible: true, blueprint_id: 6, print_provider_id: 1,
    variants: [{ id: 101, sku: "H-S", cost: 2100, price: 3999, title: "Black / S", grams: 500, is_enabled: true, is_available: true }, { id: 102, sku: "H-M", cost: 2100, price: 3999, title: "Black / M", is_enabled: true, is_available: false }, { id: 103, cost: 2100, price: 3999, title: "Off", is_enabled: false, is_available: true }],
    images: [{ src: "https://images.printify.com/b.jpg", is_default: false }, { src: "https://images.printify.com/a.jpg", is_default: true }] }] },
  products2: { current_page: 2, last_page: 2, total: 2, data: [{ id: "pB", title: "Poster", visible: true, variants: [{ id: 201, cost: 800, price: 1999, title: "A3", is_enabled: true, is_available: true }], images: [{ src: "https://images.printify.com/p.jpg", is_default: true }] }] },
  shipping: { standard: 499, priority: 899, economy: 399 },
  orderCreated: { id: "5a96f649b2439217d070f507" },
  duplicate: { status: "error", code: 409, message: "Order with this external_id already exists", order: { id: "5a96f649b2439217d070f507", external_id: "ORD-1:printify" } },
  orderOnHold: { id: "5a96f649b2439217d070f507", status: "on-hold", total_price: 2100, total_shipping: 499 },
  orderFulfilled: { id: "5a96f649b2439217d070f507", status: "fulfilled", shipments: [{ carrier: "usps", number: "9400", url: "https://t", delivered_at: "2026-12-01T10:00:00Z" }], fulfilled_at: "2026-11-30T10:00:00Z" },
};

// ---- BigBuy (api.bigbuy.eu/rest/doc.json + API guide) ----
export const bigbuy = {
  taxonomies: [{ id: 2501, name: "Electronics" }, { id: 2609, name: "Home" }],
  products2501: [
    { id: 1, sku: "S1", wholesalePrice: "10.00", retailPrice: "14.00", active: 1, weight: 0.5 },
    { id: 2, sku: "S2", wholesalePrice: "20.00", active: 1 },
    { id: 3, sku: "S3", wholesalePrice: "5.00", active: 0 },
  ],
  variations2501: [{ id: 91, sku: "S2-A", product: 2, wholesalePrice: 20, extraWeight: 0 }, { id: 92, sku: "S2-B", product: 2, wholesalePrice: 22 }],
  info2501: [{ id: 1, name: "USB Hub", description: "<b>4 ports</b>", isoCode: "en" }, { id: 2, name: "Smart Plug", description: "WiFi", isoCode: "en" }, { id: 3, name: "Inactive", isoCode: "en" }],
  images2501: [{ id: 1, images: [{ url: "https://cdnbigbuy.com/1b.jpg", isCover: false, position: 2 }, { url: "https://cdnbigbuy.com/1a.jpg", isCover: true, position: 1 }] }, { id: 2, images: [{ url: "https://cdnbigbuy.com/2.jpg", isCover: true }] }],
  stock2501: [{ id: 1, sku: "S1", stocks: [{ quantity: 4, minHandlingDays: 0, maxHandlingDays: 1 }, { quantity: 6, minHandlingDays: 2, maxHandlingDays: 4 }] }, { id: 2, sku: "S2", stocks: [{ quantity: 0, minHandlingDays: 0, maxHandlingDays: 1 }] }],
  varStock2501: [{ id: 91, stocks: [{ quantity: 7, minHandlingDays: 0, maxHandlingDays: 1 }] }, { id: 92, stocks: [{ quantity: 0, minHandlingDays: 0, maxHandlingDays: 1 }] }],
  products2609: [{ id: 5, sku: "H1", wholesalePrice: "3.50", active: 1 }],
  info2609: [{ id: 5, name: "Towel", description: "Cotton", isoCode: "en" }],
  images2609: [{ id: 5, images: [{ url: "https://cdnbigbuy.com/5.jpg", isCover: true }] }],
  stock2609: [{ id: 5, stocks: [{ quantity: 12, minHandlingDays: 0, maxHandlingDays: 1 }] }],
  shipping: [{ shippingOptions: [{ shippingService: { id: "gls", name: "GLS", serviceName: "GLS Standard", delay: "24/48h" }, cost: 6 }, { shippingService: { id: "dhl", delay: "3-5 days", name: "DHL" }, cost: 12 }] }],
  check: { total: 25.5, totalWithoutTaxes: 20, totalWithoutTaxesAndWithoutShippingCost: 15 },
  tracking: [{ id: 15012345, reference: "ORD-1:bigbuy", trackings: [{ trackingNumber: "TR1", statusDescription: "In transit", statusDate: "2026-12-01", carrier: { id: "gls", name: "GLS" } }, { trackingNumber: "TR1", statusDescription: "Delivered", statusDate: "2026-12-03", carrier: { id: "gls", name: "GLS" } }] }],
};

// ---- Supliful (public-api.supliful.com/v1/openapi.json) ----
export const supliful = {
  me: { connection: { id: "con_1", name: "My store" } },
  page1: { data: [{ id: "prd_1", name: "Whey Protein", shortDescription: "Short", description: "Long", sku: "WP-1", retailPrice: 29.5, imageUrl: "https://cdn.supliful.com/1.jpg", mockupUrls: ["https://cdn.supliful.com/1m.jpg"], dimensions: { width: 1, height: 1, length: 1, unit: "INCH" }, weight: { value: 2, unit: "POUND" }, available: true, status: "active", updatedAt: "2026-11-01T00:00:00Z" }], nextCursor: "c2" },
  page2: { data: [{ id: "prd_2", name: "Old Bar", shortDescription: "", description: "", sku: null, retailPrice: 3, imageUrl: null, mockupUrls: [], dimensions: { width: 1, height: 1, length: 1, unit: "INCH" }, weight: { value: 100, unit: "GRAM" }, available: false, status: "discontinued", updatedAt: "2026-11-01T00:00:00Z" }], nextCursor: null },
  order: { id: "ord_1", testMode: true, status: "NEW", createdAt: "2026-12-01T00:00:00Z", externalOrderId: "ORD-1:supliful", lines: [{ productId: "prd_1", quantity: 1 }] },
  shipped: { id: "ord_1", testMode: false, externalOrderId: "ORD-1:supliful", status: "COMPLETED", onHold: false, onHoldReasons: [], createdAt: "2026-12-01T00:00:00Z", shipments: [{ id: "sh_1", status: "shipped", trackingNumber: "1Z999", trackingUrl: "https://t", createdAt: "2026-12-02T00:00:00Z", lineIds: ["l1"] }] },
  held: { id: "ord_1", testMode: false, externalOrderId: "x", status: "ACCEPTED", onHold: true, onHoldReasons: ["payment_required"], createdAt: "2026-12-01T00:00:00Z", shipments: [] },
  problem401: { type: "https://developers.supliful.com/errors/invalid-api-key", title: "Invalid API key", status: 401, detail: "The API key is not valid." },
};

export const orderReq = {
  idempotencyKey: "ORD-1:x", orderNumber: "ORD-1",
  shipping: { countryCode: "US", province: "IL", city: "Wheaton", address: "1 Main St", zip: "60187", customerName: "Jane Q Public", phone: "5551234567" },
  items: [{ externalVariantId: "10", quantity: 1 }], shippingMethod: "Standard",
};
