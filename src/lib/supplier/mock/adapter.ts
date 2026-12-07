import type {
  FreightQuote,
  FreightRequest,
  SupplierAdapter,
  SupplierOrderRequest,
  SupplierOrderResult,
  SupplierProductDetail,
  SupplierProductSummary,
  SupplierTracking,
} from "../types";
import { SupplierError } from "../types";

/** In-memory supplier used for sandbox testing. Never contacts a real supplier. */
export class MockSupplier implements SupplierAdapter {
  readonly code = "mock";
  readonly name = "Mock Supplier (sandbox)";
  readonly supportsNeutralPackaging = true;
  readonly submitted = new Map<string, SupplierOrderResult>();
  failNextOrder = false;

  constructor(private readonly catalog: SupplierProductDetail[] = []) {}

  async searchProducts(q: { keyword?: string; page: number; pageSize: number }): Promise<SupplierProductSummary[]> {
    return this.catalog
      .filter((p) => !q.keyword || p.title.toLowerCase().includes(q.keyword.toLowerCase()))
      .slice((q.page - 1) * q.pageSize, q.page * q.pageSize);
  }

  /** The sandbox knows its own size exactly. */
  async reportedTotal(): Promise<number | null> {
    return this.catalog.length;
  }

  async getProduct(externalId: string): Promise<SupplierProductDetail | null> {
    return this.catalog.find((p) => p.externalId === externalId) ?? null;
  }

  async getFreight(req: FreightRequest): Promise<FreightQuote[]> {
    const units = req.items.reduce((s, i) => s + i.quantity, 0);
    return [{ method: "Standard", costCents: 399 + 50 * Math.max(0, units - 1), minDays: 7, maxDays: 14 }];
  }

  async createOrder(req: SupplierOrderRequest): Promise<SupplierOrderResult> {
    const existing = this.submitted.get(req.idempotencyKey);
    if (existing) return existing; // idempotent replay
    if (this.failNextOrder) {
      this.failNextOrder = false;
      throw new SupplierError("simulated supplier failure", this.code, true);
    }
    const result: SupplierOrderResult = {
      externalOrderId: `MOCK-${req.idempotencyKey}`,
      costCents: 0,
      status: "CONFIRMED",
    };
    this.submitted.set(req.idempotencyKey, result);
    return result;
  }

  async getTracking(externalOrderId: string): Promise<SupplierTracking | null> {
    return { externalOrderId, status: "SHIPPED", trackingNumber: "MOCK123456", carrier: "MockPost" };
  }

  async cancelOrder(externalOrderId: string): Promise<void> {
    for (const [k, v] of this.submitted) if (v.externalOrderId === externalOrderId) this.submitted.delete(k);
  }
}
