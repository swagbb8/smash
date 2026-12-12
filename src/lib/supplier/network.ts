import type { PrismaClient } from "@prisma/client";
import { SUPPLIER_DEFINITIONS, type SupplierDefinition } from "./definitions";
import { honestStatus } from "./connections";

/**
 * Supplier Network: every connected and candidate supplier with an honest maturity level worked out from evidence
 * (code in the repo, saved credentials, a passed connection test, published listings, accepted orders, payments),
 * never from a name being on the list.
 */
export const MATURITY = [
  "Under research", "Documentation verified", "Credentials required", "Adapter implemented", "Authentication verified",
  "Catalog verified", "Ordering verified", "Payment verified", "Production approved",
] as const;
export type Maturity = (typeof MATURITY)[number] | "Suspended";

/** Facts that research established; anything absent is shown as not verified. */
const US_WAREHOUSE: Record<string, boolean> = {
  cj: true, eprolo: true, koleimports: true, essentialpet: true, teledynamics: true, greendropship: true, printful: true, printify: true,
  bigbuy: false, matterhorn: false, dropxl: false,
};
const PUBLIC_DOCS = new Set(["cj", "aliexpress", "printful", "printify", "prodigi", "bigbuy", "supliful", "pod-network"]);
const BILLING: Record<string, string> = {
  cj: "Prepaid wallet (you top it up)", printful: "Card on file, charged per order", printify: "Card on file, charged per order",
  prodigi: "Account billed per order", aliexpress: "You pay each order in AliExpress", eprolo: "Card per order (not verified)",
};
const ACCESS_REQUEST = new Set(["eprolo", "hypersku", "banggood", "teledynamics", "koleimports", "essentialpet", "matterhorn"]);

export type NetworkEntry = {
  code: string; name: string; maturity: Maturity; next: string; departments: string[]; price: "free" | "paid" | "unknown";
  billing: string; publicDocs: boolean; usWarehouse: boolean | null; needsAccount: boolean; liveProducts: number;
  registrationUrl: string | null; docsUrl: string | null; cost: string; notes: string; ownerSteps: string[]; accessRequest: string | null;
};

export function accessRequestMessage(name: string) {
  return `Hello, I operate an independent Next.js e-commerce website called SMASH. I would like to integrate ${name} directly through your authorized API or product feed. Please provide your developer documentation, authentication requirements, catalog endpoints, inventory endpoints, shipping quotation endpoints, order creation endpoints, payment methods, tracking endpoints, rate limits and sandbox availability. Please also confirm whether there are any registration, subscription or API access fees, and any order minimums.`;
}

function priceOf(d: SupplierDefinition): NetworkEntry["price"] {
  const c = d.subscriptionCost.toLowerCase();
  if (c.startsWith("free")) return "free";
  if (c.startsWith("paid")) return "paid";
  return "unknown";
}

export async function supplierNetwork(db: PrismaClient): Promise<NetworkEntry[]> {
  const [rows, listings, ordered, paid] = await Promise.all([
    db.supplier.findMany({ include: { reliability: true } }),
    db.supplierListing.groupBy({ by: ["supplierId"], where: { status: "PUBLISHED", product: { published: true } }, _count: { _all: true } }),
    db.supplierOrder.groupBy({ by: ["supplierId"], where: { status: { in: ["SUBMITTED", "CONFIRMED", "SHIPPED"] } }, _count: { _all: true } }),
    db.supplierOrder.groupBy({ by: ["supplierId"], where: { paymentStatus: "PAID" }, _count: { _all: true } }),
  ]);
  const byCode = new Map(rows.map((r) => [r.code, r]));
  const count = (xs: { supplierId: string; _count: { _all: number } }[], id?: string) => (id ? xs.find((x) => x.supplierId === id)?._count._all ?? 0 : 0);

  return SUPPLIER_DEFINITIONS.filter((d) => d.kind !== "MOCK").map((d) => {
    const row = byCode.get(d.code);
    const built = d.adapter === "built" || d.adapter === "generic-feed";
    const verified = !!row && honestStatus(row.connectionStatus, row.kind) === "Verified";
    const live = count(listings, row?.id);
    const orders = count(ordered, row?.id);
    const cardBilled = !!row && row.fundingType !== "PREPAID_MANUAL_TOPUP" && row.fundingType !== "PREPAID_AUTOMATIC_TOPUP";
    let maturity: Maturity;
    let next: string;
    if (row?.reliability?.suspendedAt) { maturity = "Suspended"; next = "Reliability fell below your limit; review before using again"; }
    else if (row?.productionApprovedAt) { maturity = "Production approved"; next = "Running"; }
    else if (orders && (count(paid, row?.id) || cardBilled)) { maturity = "Payment verified"; next = "Approve for production"; }
    else if (orders) { maturity = "Ordering verified"; next = "Verify payment on the first order"; }
    else if (live) { maturity = "Catalog verified"; next = "Run a test order"; }
    else if (verified) { maturity = "Authentication verified"; next = "Run an import"; }
    else if (built && row?.encryptedCredentials) { maturity = "Adapter implemented"; next = "Run Test connection"; }
    else if (built) { maturity = "Credentials required"; next = d.ownerSteps?.[0] ?? "Create an account and paste the keys"; }
    else if (d.docsUrl && PUBLIC_DOCS.has(d.code)) { maturity = "Documentation verified"; next = "Adapter to be written from the public docs"; }
    else { maturity = "Under research"; next = ACCESS_REQUEST.has(d.code) ? "Ask them for API or feed access (message below)" : "Not prioritised"; }
    return {
      code: d.code, name: d.name, maturity, next, departments: d.departments ?? [], price: priceOf(d),
      billing: BILLING[d.code] ?? "Not verified", publicDocs: PUBLIC_DOCS.has(d.code), usWarehouse: US_WAREHOUSE[d.code] ?? null,
      needsAccount: !!d.registrationUrl, liveProducts: live, registrationUrl: d.registrationUrl, docsUrl: d.docsUrl ?? null,
      cost: d.subscriptionCost, notes: d.notes, ownerSteps: d.ownerSteps ?? [],
      accessRequest: ACCESS_REQUEST.has(d.code) ? accessRequestMessage(d.name.split(" (")[0]) : null,
    };
  });
}

export type NetworkFilter = { q?: string; dept?: string; price?: string; auto?: boolean; docs?: boolean; us?: boolean; status?: string };

export function filterNetwork(list: NetworkEntry[], f: NetworkFilter) {
  const q = f.q?.toLowerCase().trim();
  return list.filter((e) =>
    (!q || `${e.name} ${e.departments.join(" ")} ${e.notes}`.toLowerCase().includes(q)) &&
    (!f.dept || e.departments.some((d) => d.toLowerCase() === f.dept!.toLowerCase()) || (f.dept === "Many" && e.departments.includes("Many"))) &&
    (!f.price || e.price === f.price) &&
    (!f.auto || /card|billed|charged/i.test(e.billing)) &&
    (!f.docs || e.publicDocs) &&
    (!f.us || e.usWarehouse === true) &&
    (!f.status || (f.status === "working" ? MATURITY.indexOf(e.maturity as (typeof MATURITY)[number]) >= MATURITY.indexOf("Authentication verified") : e.maturity === f.status)),
  ).sort((a, b) => (MATURITY.indexOf(b.maturity as never) - MATURITY.indexOf(a.maturity as never)) || a.name.localeCompare(b.name));
}
