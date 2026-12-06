// Supplier catalogue shown in the Connection Center.
// Only facts confirmed during research are stated. Anything not confirmed is "Not verified" so the owner checks it.
// adapter: "built" = code exists in this repo; "generic-feed" = connectable with a feed URL, no code;
// "planned" = no adapter yet.

export interface CredentialField { key: string; label: string; secret: boolean; help?: string; optional?: boolean }

export interface SupplierDefinition {
  code: string;
  name: string;
  kind: "API" | "FEED" | "MOCK";
  adapter: "built" | "generic-feed" | "planned" | "sandbox";
  registrationUrl: string | null;
  subscriptionCost: string;
  credentials: CredentialField[];
  notes: string;
}

export const SUPPLIER_DEFINITIONS: SupplierDefinition[] = [
  { code: "mock", name: "Sandbox (MOCK data — never real merchandise)", kind: "MOCK", adapter: "sandbox", registrationUrl: null,
    subscriptionCost: "Free", credentials: [], notes: "Generated test products. Kept separate from production listings." },
  { code: "cj", name: "CJdropshipping", kind: "API", adapter: "built", registrationUrl: null,
    subscriptionCost: "Not verified — check the CJ account page", credentials: [
      { key: "apiKey", label: "API key", secret: true, help: "From your CJ account API settings" },
      { key: "openId", label: "Open ID (webhook signing)", secret: true, help: "Used to verify inbound webhooks" },
    ], notes: "Auth, token refresh, webhook signing and registration are implemented. Tracking and cancel endpoints are not verified." },
  { code: "feed", name: "Authorised product feed (CSV or JSON)", kind: "FEED", adapter: "generic-feed", registrationUrl: null,
    subscriptionCost: "Depends on the supplier", credentials: [
      { key: "feedUrl", label: "Feed URL", secret: false, help: "HTTPS link the supplier gives you" },
      { key: "authHeader", label: "Authorisation header", secret: true, optional: true, help: "e.g. Bearer token, if the feed is private" },
    ], notes: "Connect any supplier that gives you a feed. You provide the field mapping in the connection settings." },
  { code: "printful", name: "Printful", kind: "API", adapter: "planned", registrationUrl: "https://www.printful.com",
    subscriptionCost: "Not verified (free account listed on research; confirm)", credentials: [
      { key: "token", label: "Private token", secret: true, help: "Created in the Printful Developer Portal" }],
    notes: "Print-on-demand. Catalog and order endpoints documented; adapter not yet written." },
  { code: "printify", name: "Printify", kind: "API", adapter: "planned", registrationUrl: "https://printify.com",
    subscriptionCost: "Not verified", credentials: [{ key: "token", label: "Personal access token", secret: true, help: "Created under My Profile → Connections" }],
    notes: "Print-on-demand. Tokens expire after one year. Adapter not yet written." },
  { code: "dropxl", name: "dropXL", kind: "API", adapter: "planned", registrationUrl: null,
    subscriptionCost: "€30 per month (stated on the vendor's page)", credentials: [{ key: "token", label: "API token", secret: true, help: "From My Account after KYC verification" }],
    notes: "Requires an activated account and KYC. Public API documentation for third parties was not confirmed." },
  { code: "wholesale2b", name: "Wholesale2B", kind: "API", adapter: "planned", registrationUrl: "https://server.wholesale2b.com/dropship-api-plan.html",
    subscriptionCost: "Free signup; API requires a plan, price not listed", credentials: [{ key: "apiKey", label: "API key", secret: true }],
    notes: "API access is on the premium plan according to the vendor. Documentation link was not provided." },
  { code: "supliful", name: "Supliful", kind: "API", adapter: "planned", registrationUrl: "https://supliful.com",
    subscriptionCost: "API included with Pro and Enterprise plans", credentials: [{ key: "storeKey", label: "API store key", secret: true, help: "Requested through live chat" }],
    notes: "Supplements and branded products. Access must be requested. Developer docs not yet read in full." },
  { code: "greendropship", name: "GreenDropShip", kind: "FEED", adapter: "generic-feed", registrationUrl: "https://greendropship.com",
    subscriptionCost: "Not listed", credentials: [], notes: "Vendor lists feeds for Amazon, Shopify, WooCommerce and eBay. No API described. Use the generic feed connector once you have the feed file." },
  { code: "europasports", name: "Europa Sports (via Inventory Source)", kind: "FEED", adapter: "generic-feed", registrationUrl: "https://www.inventorysource.com",
    subscriptionCost: "Free Inventory Source account to preview feeds", credentials: [], notes: "Feed delivered through Inventory Source automation. No direct API." },
  { code: "rocktomic", name: "Rocktomic", kind: "FEED", adapter: "planned", registrationUrl: "https://join.rocktomic.com/2-0",
    subscriptionCost: "Not listed", credentials: [], notes: "White-label supplements with minimum order quantities. No API or feed documented. Requires a business conversation before any import." },
  { code: "musclefoods", name: "Muscle Foods USA", kind: "FEED", adapter: "planned", registrationUrl: "https://musclefoodsusa.com",
    subscriptionCost: "Not listed", credentials: [], notes: "Wholesale to gyms and specialty retailers via B2B portal. Dropshipping not described." },
];

export function definitionFor(code: string) {
  return SUPPLIER_DEFINITIONS.find((d) => d.code === code);
}
