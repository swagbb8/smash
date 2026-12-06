// Evaluation matrix for supplier research. Only "Working adapter" rows have code in this repository.
// Everything else is researched-but-unbuilt, and must not be shown as an integration.
// Status: verified = confirmed on the supplier's public docs during research; unverified = not checked yet.
export const SUPPLIER_MATRIX = [
  { name: "CJdropshipping", api: "Official REST API v2.0 (docs verified)", neutral: "Verify per product", integration: "Working adapter (needs API key)", notes: "Auth via API key → 180-day tokens; 1–6 req/s by sales level. Tracking and webhook endpoints not yet verified." },
  { name: "Printful", api: "Official REST API (not yet verified)", neutral: "Yes, branded packing slip optional (unverified)", integration: "Planned — not built", notes: "Print-on-demand; strong for apparel and mugs. Needs verification of packing-slip and order endpoints." },
  { name: "Spocket", api: "Platform with store connectors (not yet verified)", neutral: "Varies by supplier (unverified)", integration: "Planned — not built", notes: "Curated US/EU suppliers. Confirm whether an API is open to third-party storefronts." },
  { name: "Syncee", api: "Marketplace connector (not yet verified)", neutral: "Varies (unverified)", integration: "Planned — not built", notes: "Aggregator; may act as a gateway to multiple suppliers. Verify terms." },
  { name: "Trendsi", api: "Not yet verified", neutral: "Unverified", integration: "Planned — not built", notes: "Fast-moving consumer goods. Verify API access before design." },
  { name: "AliExpress", api: "Open Platform API (not yet verified)", neutral: "Generally no branded packing; verify", integration: "Planned — not built", notes: "Large catalogue; many listings lack authorised images or reliable stock. Strict eligibility filters required." },
] as const;
