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
import { CJClient } from "./client";

/**
 * CJdropshipping adapter.
 *
 * Verified against developers.cjdropshipping.com:
 *   GET  /product/listV2            (keyWord, page, size, categoryId, countryCode)
 *   GET  /product/query             (pid | productSku | variantSku, countryCode)
 *   POST /logistic/freightCalculate (startCountryCode, endCountryCode, products[{vid, quantity}])
 *   POST /shopping/order/createOrderV2 (payType=3 = create only, no balance charge)
 *
 * NOT yet verified (endpoint paths not readable from the docs pages available):
 *   order tracking and order cancellation. These throw until confirmed.
 *   Webhook/push notifications are also unverified; tracking is polled instead.
 */
export class CJAdapter implements SupplierAdapter {
  readonly code = "cj";
  readonly name = "CJdropshipping";
  // CJ offers blind/neutral shipping via its own packing products; confirm per product with the
  // "shopMethod" / packaging flags before listing. Kept false until verified on a live account.
  readonly supportsNeutralPackaging = false;
  // CJ parcel freight from its warehouses is priced by weight, so imports can reuse a quote per weight band.
  readonly freightPricedByWeight = true;

  constructor(private readonly client: CJClient, private readonly countryCode = "US") {}

  async searchProducts(q: { keyword?: string; categoryId?: string; page: number; pageSize: number }): Promise<SupplierProductSummary[]> {
    type Item = { id: string; nameEn: string; bigImage?: string; sellPrice?: string | number; categoryName?: string; threeCategoryName?: string | null };
    // The live listV2 response nests the items: data.content[].productList (seen 2026-12-07 with a real key).
    // data.productList (as in older docs and our fixtures) is still accepted.
    const res = await this.client.get<{ productList?: Item[]; content?: Array<{ productList?: Item[] }> }>(
      `/product/listV2?${new URLSearchParams({
        page: String(q.page),
        size: String(Math.min(100, q.pageSize)),
        countryCode: this.countryCode,
        ...(q.keyword ? { keyWord: q.keyword } : {}),
        ...(q.categoryId ? { categoryId: q.categoryId } : {}),
      })}`,
    );
    const items = res.data.productList ?? (res.data.content ?? []).flatMap((c) => c.productList ?? []);
    return items.map((p) => ({
      externalId: p.id,
      title: p.nameEn,
      imageUrls: p.bigImage ? [p.bigImage] : [],
      category: p.categoryName ?? p.threeCategoryName ?? undefined,
      sellPriceCents: toCents(p.sellPrice),
    }));
  }

  async getProduct(externalId: string): Promise<SupplierProductDetail | null> {
    const res = await this.client.get<{
      pid: string;
      productNameEn: string;
      description?: string;
      productImageSet?: string[];
      categoryName?: string;
      sellPrice?: string | number;
      variants?: Array<{
        vid: string;
        variantSku?: string;
        variantNameEn?: string;
        variantSellPrice?: string | number;
        variantWeight?: number;
        inventories?: Array<{ totalInventory?: number }> | null;
        inventoryNum?: number | null;
      }>;
    } | null>(`/product/query?${new URLSearchParams({ pid: externalId, countryCode: this.countryCode })}`);
    const p = res.data;
    if (!p) return null;
    return {
      externalId: p.pid,
      title: p.productNameEn,
      description: p.description ?? "",
      imageUrls: p.productImageSet ?? [],
      category: p.categoryName,
      sellPriceCents: toCents(p.sellPrice),
      variants: (p.variants ?? []).map((v) => ({
        externalVariantId: v.vid,
        sku: v.variantSku,
        optionLabel: v.variantNameEn ?? v.variantSku ?? v.vid,
        costCents: toCents(v.variantSellPrice),
        // Live responses carry inventoryNum and inventories: null; per-warehouse inventories are summed when present.
        stock: v.inventories?.length ? v.inventories.reduce((s, i) => s + (i.totalInventory ?? 0), 0) : (v.inventoryNum ?? 0),
        weightGrams: v.variantWeight,
      })),
    };
  }

  async getFreight(req: FreightRequest): Promise<FreightQuote[]> {
    const res = await this.client.post<Array<{
      logisticName: string;
      logisticPrice: number;
      logisticAging?: string;
    }>>("/logistic/freightCalculate", {
      startCountryCode: "CN",
      endCountryCode: req.destinationCountry,
      products: req.items.map((i) => ({ vid: i.externalVariantId, quantity: i.quantity })),
    });
    return (res.data ?? []).map((o) => {
      const [minD, maxD] = parseAging(o.logisticAging);
      return { method: o.logisticName, costCents: Math.round(o.logisticPrice * 100), minDays: minD, maxDays: maxD };
    });
  }

  async createOrder(req: SupplierOrderRequest): Promise<SupplierOrderResult> {
    // payType=3: create the order without charging the CJ balance. Spending is authorised separately
    // by the controls layer before this method is reached.
    const res = await this.client.post<{ orderId: string; actualPayment?: number; orderStatus?: string }>(
      "/shopping/order/createOrderV2",
      {
        orderNumber: req.orderNumber,
        shippingCountryCode: req.shipping.countryCode,
        shippingCountry: req.shipping.countryCode,
        shippingProvince: req.shipping.province,
        shippingCity: req.shipping.city,
        shippingCustomerName: req.shipping.customerName,
        shippingAddress: req.shipping.address,
        shippingZip: req.shipping.zip,
        shippingPhone: req.shipping.phone,
        logisticName: req.shippingMethod,
        fromCountryCode: "CN",
        payType: 3,
        products: req.items.map((i) => ({ vid: i.externalVariantId, quantity: i.quantity })),
      },
    );
    return {
      externalOrderId: res.data.orderId,
      costCents: Math.round((res.data.actualPayment ?? 0) * 100),
      status: "SUBMITTED",
    };
  }

  async getTracking(_externalOrderId: string): Promise<SupplierTracking | null> {
    throw new SupplierError("CJ tracking endpoint not yet verified against docs", "cj", false);
  }

  async cancelOrder(_externalOrderId: string): Promise<void> {
    throw new SupplierError("CJ cancel endpoint not yet verified against docs", "cj", false);
  }
}

export function toCents(v: string | number | undefined | null): number {
  if (v === undefined || v === null || v === "") return 0;
  const n = typeof v === "number" ? v : Number.parseFloat(v);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

export function parseAging(s?: string): [number | undefined, number | undefined] {
  if (!s) return [undefined, undefined];
  const m = s.match(/(\d+)\D+(\d+)/);
  return m ? [Number(m[1]), Number(m[2])] : [undefined, undefined];
}
