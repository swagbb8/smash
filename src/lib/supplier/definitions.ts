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
  /** Official documentation the adapter was written from (or research found). */
  docsUrl?: string;
  /** What the owner must do before this supplier works. */
  ownerSteps?: string[];
  rateLimit?: string;
  /** How far the code has been proven: "docs-fixtures" = written from official docs, tested with recorded fixtures only. */
  implementation?: "none" | "docs-fixtures" | "live-verified-by-owner-test";
  departments?: string[];
}

export const SUPPLIER_DEFINITIONS: SupplierDefinition[] = [
  { code: "mock", name: "Sandbox (MOCK data — never real merchandise)", kind: "MOCK", adapter: "sandbox", registrationUrl: null,
    subscriptionCost: "Free", credentials: [], notes: "Generated test products. Kept separate from production listings." },
  { code: "cj", name: "CJdropshipping", kind: "API", adapter: "built", registrationUrl: "https://cjdropshipping.com/register",
    subscriptionCost: "Free account; you pay per order from your CJ balance", credentials: [
      { key: "apiKey", label: "API key", secret: true, help: "From your CJ account API settings" },
      { key: "openId", label: "Open ID (webhook signing)", secret: true, help: "Used to verify inbound webhooks", optional: true },
    ], notes: "Auth, token refresh, webhook signing and registration are implemented. Tracking and cancel endpoints are not verified.",
    docsUrl: "https://developers.cjdropshipping.com/", rateLimit: "1-6 requests/s by sales level", implementation: "docs-fixtures",
    departments: ["Electronics", "Home", "Clothing", "Pets", "Fitness", "Beauty", "Toys", "Tools", "Automotive"],
    ownerSteps: ["Create a CJ account and request API access.", "Paste the API key here and run Test connection."] },
  { code: "aliexpress", name: "AliExpress Dropshipping", kind: "API", adapter: "built", registrationUrl: "https://openservice.aliexpress.com",
    subscriptionCost: "Free developer app; you pay per order in AliExpress", credentials: [
      { key: "appKey", label: "App Key", secret: false, help: "From your app in the AliExpress Open Platform console" },
      { key: "appSecret", label: "App Secret", secret: true, help: "From the same app page" },
      { key: "authCode", label: "Authorisation code", secret: true, optional: true, help: "After approving the app, AliExpress sends you back with ?code=… in the address. Paste that code; SMASH swaps it for an access token and renews it automatically." },
      { key: "accessToken", label: "Access token (only if you already have one)", secret: true, optional: true },
    ],
    notes: "Catalogue import walks every dropshipping feed (product, variants, stock, weight, US shipping quotes). Written from the Open Platform request format and tested with fixtures only; not yet run against the live API. Order placement is not switched on: AliExpress orders are placed by you in AliExpress.",
    docsUrl: "https://openservice.aliexpress.com/doc/doc.htm", implementation: "docs-fixtures", rateLimit: "Not published; the import pauses and resumes when AliExpress reports a limit",
    departments: ["Many"],
    ownerSteps: [
      "Sign in at openservice.aliexpress.com with your AliExpress account and register as a developer.",
      "Create an app of the Dropshipping type (approval can take a few days). Set its callback URL to your store's address.",
      "Paste the App Key and App Secret here, then open the authorise link shown after saving, approve, and paste the code from the address bar.",
      "Run Test connection, then Enable.",
    ] },
  { code: "feed", name: "Authorised product feed (CSV or JSON)", kind: "FEED", adapter: "generic-feed", registrationUrl: null,
    subscriptionCost: "Depends on the supplier", credentials: [
      { key: "feedUrl", label: "Feed URL", secret: false, help: "HTTPS link the supplier gives you" },
      { key: "authHeader", label: "Authorisation header", secret: true, optional: true, help: "e.g. Bearer token, if the feed is private" },
    ], notes: "Connect any supplier that gives you a feed. You provide the field mapping in the connection settings." },
  { code: "printful", name: "Printful", kind: "API", adapter: "built", registrationUrl: "https://www.printful.com/auth/signup",
    subscriptionCost: "No monthly fee for the API; you pay per order (product + shipping) and per-order costs are charged to the card on file", credentials: [
      { key: "token", label: "Private token", secret: true, help: "Developer Portal (developers.printful.com) > Private tokens; scopes: orders, sync_products" },
      { key: "storeId", label: "Store ID", secret: false, optional: true, help: "Only for account-level tokens (sent as X-PF-Store-Id)" },
      { key: "autoConfirm", label: "Auto-confirm orders (true/false)", secret: false, optional: true, help: "Default false: orders stay as drafts you approve in Printful. true charges your Printful card automatically." },
    ],
    notes: "Print-on-demand. Sellable items are the sync products in your Printful store (you add designs there). Catalogue, freight quote, order create/lookup/cancel and tracking implemented from the official docs; untested against the live API.",
    docsUrl: "https://developers.printful.com/docs/", rateLimit: "120 requests / 60 s (429 + Retry-After)", implementation: "docs-fixtures",
    departments: ["Clothing", "Home", "Accessories", "Print on demand"],
    ownerSteps: ["Create a Printful account and a store (manual order platform / API).", "Add products with your own designs to the store.", "In the Developer Portal create a private token with orders + sync_products scopes.", "Paste the token here, run Test connection, then enable."] },
  { code: "printify", name: "Printify", kind: "API", adapter: "built", registrationUrl: "https://printify.com/app/auth/signup",
    subscriptionCost: "Free plan available; paid Premium plan lowers product costs (check printify.com/pricing). Orders are charged per order.", credentials: [
      { key: "token", label: "Personal access token", secret: true, help: "My Profile > Connections > Personal access token (valid one year)" },
      { key: "shopId", label: "Shop ID", secret: false, optional: true, help: "Needed only if the account has more than one shop" },
      { key: "autoSubmit", label: "Auto-send orders to production (true/false)", secret: false, optional: true, help: "Default false: orders wait on hold until you approve them in Printify." },
    ],
    notes: "Print-on-demand. Sellable items are the products in your Printify shop. Costs, freight, order create (409 = idempotent replay), send-to-production, cancel and tracking implemented from the official OpenAPI spec; untested against the live API.",
    docsUrl: "https://developers.printify.com/", rateLimit: "600 requests/min global, 100/min catalog (429)", implementation: "docs-fixtures",
    departments: ["Clothing", "Home", "Accessories", "Print on demand"],
    ownerSteps: ["Create a Printify account and a shop (a manual / API shop).", "Create products with your designs.", "Generate a personal access token and paste it here.", "Run Test connection, then enable. Tokens expire after one year."] },
  { code: "dropxl", name: "dropXL", kind: "API", adapter: "planned", registrationUrl: null,
    subscriptionCost: "€30 per month (stated on the vendor's page)", credentials: [{ key: "token", label: "API token", secret: true, help: "From My Account after KYC verification" }],
    notes: "Requires an activated account and KYC. Public API documentation for third parties was not confirmed." },
  { code: "supliful", name: "Supliful", kind: "API", adapter: "built", registrationUrl: "https://supliful.com/stores",
    subscriptionCost: "API is included with the Pro plan or higher (check supliful.com/pricing); products are paid per order", credentials: [
      { key: "apiKey", label: "API key", secret: true, help: "Supliful app > your store connection > API key" },
      { key: "shippingEstimateUsd", label: "Shipping estimate per order (USD)", secret: false, optional: true, help: "Supliful has no shipping-rate API; without this, listings stay unpublished" },
      { key: "allowOrders", label: "Allow Supliful to place orders (true/false)", secret: false, optional: true, help: "Default false: orders are refused by the adapter" },
      { key: "testMode", label: "Test mode (true/false)", secret: false, optional: true, help: "true creates documented test_ orders that charge nothing" },
    ],
    notes: "Supplements and branded products. Implemented from the official OpenAPI document and developer docs; untested against the live API. Cost basis is retailPrice because no wholesale field is exposed. Supplements need the ingestible compliance gate.",
    docsUrl: "https://developers.supliful.com", rateLimit: "Not documented; adapter sends at most 5 requests/s and honours 429", implementation: "docs-fixtures",
    departments: ["Supplements", "Energy drinks / powders", "Beauty"],
    ownerSteps: ["Create a Supliful account on the Pro plan.", "Create a store connection and expose products to it.", "Copy the API key here, set a shipping estimate.", "Run Test connection; rehearse with test mode before allowing real orders."] },
  { code: "greendropship", name: "GreenDropShip", kind: "FEED", adapter: "generic-feed", registrationUrl: "https://greendropship.com",
    subscriptionCost: "Not listed", credentials: [], notes: "Vendor lists feeds for Amazon, Shopify, WooCommerce and eBay. No API described. Use the generic feed connector once you have the feed file." },
  { code: "europasports", name: "Europa Sports (via Inventory Source)", kind: "FEED", adapter: "generic-feed", registrationUrl: "https://www.inventorysource.com",
    subscriptionCost: "Free Inventory Source account to preview feeds", credentials: [], notes: "Feed delivered through Inventory Source automation. No direct API." },
  { code: "rocktomic", name: "Rocktomic", kind: "FEED", adapter: "planned", registrationUrl: "https://join.rocktomic.com/2-0",
    subscriptionCost: "Not listed", credentials: [], notes: "White-label supplements with minimum order quantities. No API or feed documented. Requires a business conversation before any import." },
  { code: "musclefoods", name: "Muscle Foods USA", kind: "FEED", adapter: "planned", registrationUrl: "https://musclefoodsusa.com",
    subscriptionCost: "Not listed", credentials: [], notes: "Wholesale to gyms and specialty retailers via B2B portal. Dropshipping not described." },
  { code: "bigbuy", name: "BigBuy (EU wholesaler)", kind: "API", adapter: "built", registrationUrl: "https://www.bigbuy.eu/en/api_bigbuy.html",
    subscriptionCost: "Dropshipping account with BigBuy; API key is issued on request; check current fees on bigbuy.eu", credentials: [
      { key: "apiKey", label: "API key", secret: true, help: "Issued by BigBuy on request (contact form)" },
      { key: "fxRate", label: "EUR to USD rate", secret: false, help: "Required: BigBuy prices are in EUR, e.g. 1.08" },
      { key: "sandbox", label: "Use sandbox (true/false)", secret: false, optional: true, help: "true uses api.sandbox.bigbuy.eu" },
      { key: "allowOrders", label: "Allow BigBuy to place orders (true/false)", secret: false, optional: true, help: "Default false. BigBuy orders are charged on creation." },
      { key: "quotePostcode", label: "Postcode for shipping estimates", secret: false, optional: true, help: "Default 10001 (US)" },
    ],
    notes: "EU wholesale catalogue (electronics, home, toys, sports, beauty, pets, tools, automotive). Catalogue walk per first-level taxonomy, stock by handling days, order check then create, tracking implemented from the official Swagger spec and guide; untested against the live API. Mostly ships from Spain; check delivery times to the US before enabling. No cancellation endpoint.",
    docsUrl: "https://api.bigbuy.eu/rest/doc", rateLimit: "Bulk catalogue endpoints ~10 calls/hour each; single calls 1/s", implementation: "docs-fixtures",
    departments: ["Electronics", "Home", "Toys", "Sports", "Beauty", "Pets", "Tools", "Automotive", "Office"],
    ownerSteps: ["Register as a BigBuy dropshipping customer.", "Request an API key via the API page.", "Enter the key and the EUR to USD rate; test against the sandbox first.", "Fund your BigBuy balance only when you are ready to take real orders."] },
  { code: "wholesale2b", name: "Wholesale2B", kind: "FEED", adapter: "generic-feed", registrationUrl: "https://www.wholesale2b.com",
    subscriptionCost: "Paid plan required for feeds/API; price not published here", credentials: [
      { key: "feedUrl", label: "Feed URL", secret: false, help: "HTTPS product feed link from your Wholesale2B account" },
      { key: "authHeader", label: "Authorisation header", secret: true, optional: true },
    ], notes: "Catalogue through the generic feed connector (CSV/XML/JSON). Orders are placed in their dashboard; there is no documented public order API, so fulfilment stays manual.",
    docsUrl: "https://www.wholesale2b.com", implementation: "docs-fixtures", departments: ["Electronics", "Home", "Clothing", "Toys", "Fitness"],
    ownerSteps: ["Subscribe to a Wholesale2B plan.", "Copy a product feed URL.", "Map its columns on the field-mapping page."] },
  { code: "inventorysource", name: "Inventory Source (supplier feeds)", kind: "FEED", adapter: "generic-feed", registrationUrl: "https://www.inventorysource.com",
    subscriptionCost: "Paid plans (see site); supplier directory covers many departments", credentials: [
      { key: "feedUrl", label: "Feed URL", secret: false, help: "HTTPS feed link from your Inventory Source account" },
      { key: "authHeader", label: "Authorisation header", secret: true, optional: true },
    ], notes: "Feeds via the generic connector. Their reseller API requires a Flxpoint signup and is not public, so no API adapter is built.",
    docsUrl: "https://www.inventorysource.com/api/", implementation: "docs-fixtures",
    departments: ["Automotive", "Pets", "Office", "Tools", "Food & grocery supplies", "Vitamins & supplements", "Sports"],
    ownerSteps: ["Create an Inventory Source account and add suppliers.", "Copy the supplier feed URL.", "Map columns on the field-mapping page."] },
  { code: "spocket", name: "Spocket", kind: "API", adapter: "planned", registrationUrl: "https://www.spocket.co",
    subscriptionCost: "Paid plans from the vendor site", credentials: [], notes: "No public developer API was found (the /api page does not exist). Works through Shopify/WooCommerce/Wix apps only. Not integrated; do not treat as connected.",
    implementation: "none", departments: ["Clothing", "Home", "Beauty", "Accessories"] },
  { code: "syncee", name: "Syncee", kind: "API", adapter: "planned", registrationUrl: "https://syncee.com",
    subscriptionCost: "Paid plans from the vendor site", credentials: [], notes: "Marketplace delivered through store apps; the public API-documentation page is a login-gated app and no endpoint spec was reachable. Not integrated.",
    implementation: "none", departments: ["Many"] },
  { code: "zendrop", name: "Zendrop", kind: "API", adapter: "planned", registrationUrl: "https://zendrop.com",
    subscriptionCost: "Paid plans from the vendor site", credentials: [], notes: "No public API documentation found; integrates through store apps. Not integrated.",
    implementation: "none", departments: ["Many"] },
  { code: "eprolo", name: "Eprolo", kind: "API", adapter: "planned", registrationUrl: "https://eprolo.com/eprolo-api/",
    subscriptionCost: "Free platform; orders paid per order", credentials: [], notes: "Eprolo says its API document is sent privately by an account support rep after you request it, so no endpoints can be implemented from public sources. Request it, then an adapter can be written.",
    docsUrl: "https://eprolo.com/eprolo-api/", implementation: "none", departments: ["Many"],
    ownerSteps: ["Create an Eprolo account.", "Message your support rep to request the API document and key.", "Share the document so the adapter can be built."] },
  { code: "doba", name: "Doba", kind: "API", adapter: "planned", registrationUrl: "https://www.doba.com",
    subscriptionCost: "Paid plans from the vendor site", credentials: [], notes: "Developer pages were not reachable from this environment (403). Not integrated.", implementation: "none", departments: ["Many"] },
  { code: "faire", name: "Faire (wholesale marketplace)", kind: "API", adapter: "planned", registrationUrl: "https://www.faire.com",
    subscriptionCost: "Free for retailers", credentials: [], notes: "Faire's public API (developers.faire.com) is for brands managing their own shop, not for retailers sourcing or dropshipping. Not integrated.",
    docsUrl: "https://developers.faire.com/docs", implementation: "none", departments: ["Gifts", "Home", "Beauty", "Food"] },
  { code: "salehoo", name: "SaleHoo (directory)", kind: "FEED", adapter: "planned", registrationUrl: "https://www.salehoo.com",
    subscriptionCost: "Paid membership", credentials: [], notes: "A supplier directory, not a supplier and not an API. Use it to find suppliers, then connect them individually.", implementation: "none" },
];

export function definitionFor(code: string) {
  return SUPPLIER_DEFINITIONS.find((d) => d.code === code);
}
