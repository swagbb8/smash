// Contract every supplier integration must implement.
// Adding a supplier = write one adapter file implementing SupplierAdapter and register it in registry.ts.

export interface SupplierProductSummary {
  externalId: string;
  title: string;
  imageUrls: string[];
  category?: string;
  brand?: string;
  sellPriceCents: number; // supplier's suggested price, informational only
}

export interface SupplierVariantDetail {
  externalVariantId: string;
  sku?: string;
  optionLabel: string;
  costCents: number;
  stock: number;
  weightGrams?: number;
}

/** Product-safety data a supplier may provide. Undefined means unknown; a product that needs a field and lacks it is held. */
export interface SupplierCompliance {
  ingredients?: string;
  allergens?: string[];          // [] = supplier states no allergens
  netQuantity?: string;
  manufacturer?: string;
  importerName?: string;
  caffeineMg?: number | null;    // per serving; 0 is a valid statement
  ageRestriction?: number | null; // null = supplier states none
  supplementFacts?: { servingSize?: string; servingsPerContainer?: string; rows: { name: string; amount: string; dailyValue?: string }[] };
  factsPanelUrl?: string;
  prop65Warning?: string;
  safetyWarnings?: string;
  directions?: string;
  upc?: string;
}

export interface SupplierProductDetail extends SupplierProductSummary {
  compliance?: SupplierCompliance;
  description: string;
  variants: SupplierVariantDetail[];
  originCountry?: string;
  restricted?: boolean;     // supplier-flagged restricted/hazardous
  recalled?: boolean;       // supplier or regulator flagged recall
}

export interface FreightQuote {
  method: string;
  costCents: number;
  minDays?: number;
  maxDays?: number;
}

export interface FreightRequest {
  destinationCountry: string;
  /** State or province code (e.g. "CA"). Without it a supplier may quote for a default region (an estimate only). */
  destinationRegion?: string;
  destinationZip?: string;
  items: { externalVariantId: string; quantity: number }[];
}

export interface SupplierOrderRequest {
  idempotencyKey: string;   // our order number + supplier code
  orderNumber: string;
  shipping: {
    countryCode: string;
    province: string;
    city: string;
    address: string;
    zip?: string;
    customerName: string;
    phone?: string;
  };
  items: { externalVariantId: string; quantity: number }[];
  shippingMethod: string;
}

export interface SupplierOrderResult {
  externalOrderId: string;
  costCents: number;
  status: "CONFIRMED" | "SUBMITTED";
  /** Set when the order was created unpaid and is paid with a separate call (CJ shipmentOrderId). */
  paymentRef?: string;
}

/** Supplier's own view of an order: whether it is paid, and tracking once shipped. */
export interface SupplierOrderStatusView {
  status: string;
  paid: boolean;
  trackingNumber?: string | null;
  carrier?: string | null;
  trackingUrl?: string | null;
}

export interface SupplierTracking {
  externalOrderId: string;
  status: "PENDING" | "SHIPPED" | "DELIVERED" | "EXCEPTION" | "CANCELLED";
  trackingNumber?: string;
  carrier?: string;
  updatedAt?: string;
}

/** One page of a full-catalogue walk. `nextCursor` is opaque to callers and safe to persist for resuming. */
export interface CatalogPage {
  items: SupplierProductDetail[];
  nextCursor: string | null;       // null = end of catalogue
  /** Catalogue size, only if the supplier API reports one. Never estimated. */
  total?: number | null;
}

export interface ConnectionProbe { ok: boolean; message: string }

export interface SupplierAdapter {
  readonly code: string;          // stable id, e.g. "cj"
  readonly name: string;
  /** True if the supplier ships without supplier branding (blind/neutral packaging). Verified per supplier. */
  readonly supportsNeutralPackaging: boolean;

  searchProducts(query: { keyword?: string; categoryId?: string; page: number; pageSize: number }): Promise<SupplierProductSummary[]>;
  getProduct(externalId: string): Promise<SupplierProductDetail | null>;
  getFreight(req: FreightRequest): Promise<FreightQuote[]>;
  /** Must be safe to call with the same idempotencyKey more than once. */
  createOrder(req: SupplierOrderRequest): Promise<SupplierOrderResult>;
  getTracking(externalOrderId: string): Promise<SupplierTracking | null>;
  cancelOrder(externalOrderId: string): Promise<void>;

  /**
   * Optional: walk the whole catalogue, full detail per item, no per-product round trips.
   * The cursor is persisted by the importer, so an interrupted run resumes where it stopped.
   */
  listCatalogPage?(cursor: string | null, pageSize: number): Promise<CatalogPage>;
  /** Optional: one cheap authenticated read-only call that proves the credentials work. Must never create or charge anything. */
  probeConnection?(): Promise<ConnectionProbe>;
  /** Optional: supplier wallet balance, for suppliers paid from a prepaid balance (CJ). */
  getBalance?(): Promise<{ availableCents: number }>;
  /** Optional: pay an order that was created unpaid, from the supplier wallet. */
  payOrder?(paymentRef: string): Promise<void>;
  /** Optional (CJ): every supplier category as an import keyword ("category:<id>"), for whole-catalogue walks. */
  categoryKeywords?(): Promise<string[]>;
  /** Optional (CJ): add created orders to the supplier's cart, where the supplier's own scheduled Auto Payment pays them. */
  addToCart?(externalOrderIds: string[]): Promise<{ added: string[]; intercepted: string[] }>;
  /** Optional: the supplier's own status for an order (used to check a payment before any retry). */
  getOrderStatus?(externalOrderId: string): Promise<SupplierOrderStatusView | null>;
  /** Optional: the catalogue size, only where the supplier API reports one (used for the import ETA). */
  reportedTotal?(): Promise<number | null>;
}

export class SupplierError extends Error {
  constructor(
    message: string,
    public readonly supplier: string,
    public readonly retryable: boolean,
    /** The supplier's own error code, when its API returns one (e.g. CJ 1602002 = product removed from shelves). */
    public readonly supplierCode?: number,
  ) {
    super(message);
    this.name = "SupplierError";
  }
}
