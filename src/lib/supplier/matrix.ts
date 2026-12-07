// Evaluation matrix for supplier research. Only "Working adapter" rows have code in this repository.
// Everything else is researched-but-unbuilt, and must not be shown as an integration.
// Status: verified = confirmed on the supplier's public docs during research; unverified = not checked yet.
export const SUPPLIER_MATRIX = [
  { name: "CJdropshipping", api: "Official REST API v2.0 (docs verified)", neutral: "Verify per product", integration: "Working adapter (needs API key)", notes: "Auth via API key → 180-day tokens; 1–6 req/s by sales level. Tracking and webhook endpoints not yet verified." },
  { name: "Printful", api: "Official REST API v1 (docs read)", neutral: "Packing slip configurable per store (per docs)", integration: "Adapter built from docs; fixtures only, not run against the live API", notes: "Print-on-demand. Draft orders by default. See docs/suppliers/printful.md." },
  { name: "Printify", api: "Official REST API + OpenAPI (docs read)", neutral: "Unbranded packaging documented; confirm per print provider", integration: "Adapter built from docs; fixtures only, not run against the live API", notes: "Print-on-demand. On-hold orders by default. See docs/suppliers/printify.md." },
  { name: "BigBuy", api: "Official Swagger + guide (docs read)", neutral: "No (ships in BigBuy cartons)", integration: "Adapter built from docs; fixtures only, not run against the live API", notes: "EU wholesaler, EUR prices, bulk catalogue calls limited to ~10/hour. See docs/suppliers/bigbuy.md." },
  { name: "Supliful", api: "Public REST API + OpenAPI (docs read)", neutral: "White-label under your brand", integration: "Adapter built from docs; fixtures only, not run against the live API", notes: "Supplements; orders refused unless explicitly allowed. See docs/suppliers/supliful.md." },
  { name: "Spocket", api: "No public developer API found (/api returns 404)", neutral: "Varies by supplier (unverified)", integration: "Not integrated", notes: "Works through store apps only." },
  { name: "Syncee", api: "Marketplace connector (not yet verified)", neutral: "Varies (unverified)", integration: "Planned — not built", notes: "Aggregator; may act as a gateway to multiple suppliers. Verify terms." },
  { name: "Trendsi", api: "Not yet verified", neutral: "Unverified", integration: "Planned — not built", notes: "Fast-moving consumer goods. Verify API access before design." },
  { name: "AliExpress", api: "Open Platform API (not yet verified)", neutral: "Generally no branded packing; verify", integration: "Planned — not built", notes: "Large catalogue; many listings lack authorised images or reliable stock. Strict eligibility filters required." },
] as const;
