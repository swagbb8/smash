import type {
  FreightQuote,
  FreightRequest,
  SupplierAdapter,
  SupplierOrderRequest,
  SupplierOrderResult,
  SupplierProductDetail,
  SupplierProductSummary,
  SupplierTracking,
  SupplierOrderStatusView,
} from "../types";
import { SupplierError } from "../types";
import { CJClient } from "./client";

/** CJ error code for a product taken off sale ("Product has been removed from shelves"). */
export const CJ_PRODUCT_REMOVED = 1602002;

/**
 * CJdropshipping adapter.
 *
 * Verified against developers.cjdropshipping.com:
 *   GET  /product/listV2            (keyWord, page, size, categoryId, countryCode)
 *   GET  /product/query             (pid | productSku | variantSku, countryCode)
 *   GET  /product/stock/getInventoryByPid (pid) — per-variant stock by warehouse country, for China-warehouse items
 *   GET  /shopping/pay/getBalance, POST /shopping/pay/payBalanceV2, GET /shopping/order/getOrderDetail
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

  /** countryCode limits search to one warehouse country (e.g. "US"); null searches every CJ warehouse. Orders ship from CN either way. */
  constructor(private readonly client: CJClient, private readonly countryCode: string | null = null) {}

  /**
   * Every third-level CJ category as an import keyword ("category:<id>"), from GET /product/getCategory (one request).
   * Walking categories covers the whole catalogue far better than text searches (a "fishing rod" search returns holders and
   * chairs; the Fishing Rods category returns rods). Categories that are never sold here are left out to save API budget.
   */
  async categoryKeywords(): Promise<string[]> {
    type Third = { categoryId: string; categoryName: string };
    type Second = { categorySecondName: string; categorySecondList?: Third[] };
    type First = { categoryFirstName: string; categoryFirstList?: Second[] };
    const res = await this.client.get<First[]>("/product/getCategory");
    const skip = /sex|adult|erotic|food|snack|beverage|drink|coffee|tea\b|supplement|vitamin|medic|pharm|tobacco|vape|cigar|e-cig|weapon|gun|ammo|knife|knives/i;
    const out: string[] = [];
    for (const f of res.data ?? []) for (const s of f.categoryFirstList ?? []) for (const t of s.categorySecondList ?? []) {
      if (!t.categoryId || skip.test(`${f.categoryFirstName} ${s.categorySecondName} ${t.categoryName}`)) continue;
      out.push(`category:${t.categoryId}`);
    }
    return out;
  }

  async searchProducts(q: { keyword?: string; categoryId?: string; page: number; pageSize: number }): Promise<SupplierProductSummary[]> {
    type Item = { id: string; nameEn: string; bigImage?: string; sellPrice?: string | number; categoryName?: string; threeCategoryName?: string | null };
    // The live listV2 response nests the items: data.content[].productList (seen 2026-12-07 with a real key).
    // data.productList (as in older docs and our fixtures) is still accepted.
    const res = await this.client.get<{ productList?: Item[]; content?: Array<{ productList?: Item[] }> }>(
      `/product/listV2?${new URLSearchParams({
        page: String(q.page),
        size: String(Math.min(100, q.pageSize)),
        ...(this.countryCode ? { countryCode: this.countryCode } : {}),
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
    // CJ answers 1602002 ("Product has been removed from shelves") for a delisted product: that is "no longer
    // available" (stock sync unpublishes it), not a transient error that leaves it on sale.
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
    } | null>(`/product/query?${new URLSearchParams({ pid: externalId, ...(this.countryCode ? { countryCode: this.countryCode } : {}) })}`)
      .catch((e: unknown) => {
        if (e instanceof SupplierError && e.supplierCode === CJ_PRODUCT_REMOVED) return null;
        throw e;
      });
    if (!res) return null;
    const p = res.data;
    if (!p) return null;
    const stockOf = (v: { inventories?: Array<{ totalInventory?: number }> | null; inventoryNum?: number | null }) =>
      v.inventories?.length ? v.inventories.reduce((s, i) => s + (i.totalInventory ?? 0), 0) : (v.inventoryNum ?? 0);
    // Products in CJ's China warehouses report no stock here; their stock comes from getInventoryByPid.
    // Only stock in the warehouse country orders ship from counts (CN unless the adapter is limited to one country).
    let byVid: Map<string, number> | null = null;
    if ((p.variants ?? []).length > 0 && (p.variants ?? []).every((v) => stockOf(v) === 0)) {
      try {
        const inv = await this.client.get<{ variantInventories?: Array<{ vid: string; inventory?: Array<{ countryCode?: string; totalInventory?: number }> }> } | null>(
          `/product/stock/getInventoryByPid?${new URLSearchParams({ pid: externalId })}`,
        );
        const ship = this.countryCode ?? "CN";
        byVid = new Map((inv.data?.variantInventories ?? []).map((x) => [x.vid, (x.inventory ?? []).filter((i) => i.countryCode === ship).reduce((s, i) => s + (i.totalInventory ?? 0), 0)]));
      } catch (e) {
        if (e instanceof Error && /rate|budget|limit/i.test(e.message)) throw e;
        byVid = null; // stock unknown: the variants stay at 0 and the product is not published
      }
    }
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
        stock: byVid ? (byVid.get(v.vid) ?? 0) : stockOf(v),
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
    const res = await this.client.post<{ orderId: string; shipmentOrderId?: string; actualPayment?: number; orderStatus?: string }>(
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
      ...(res.data.shipmentOrderId ? { paymentRef: res.data.shipmentOrderId } : {}),
    };
  }

  /** GET /shopping/pay/getBalance: data.amount is the wallet balance in USD. */
  async getBalance(): Promise<{ availableCents: number }> {
    const res = await this.client.get<{ amount?: number | null; freezeAmount?: number | null } | null>("/shopping/pay/getBalance");
    const amount = res.data?.amount ?? 0;
    const frozen = res.data?.freezeAmount ?? 0;
    return { availableCents: Math.max(0, Math.round((amount - frozen) * 100)) };
  }

  /** POST /shopping/pay/payBalanceV2 { shipmentOrderId }: pays an order created with payType=3 from the CJ wallet. */
  /**
   * POST /shopping/order/addCart {cjOrderIdList}: puts orders created with payType 3 into the CJ cart (Orders Picking).
   * With Auto Payment switched on in My CJ, CJ submits and pays cart orders daily at the owner's chosen time, from the
   * wallet or the bound card. Returns which orders CJ accepted and which it intercepted.
   */
  async addToCart(externalOrderIds: string[]): Promise<{ added: string[]; intercepted: string[] }> {
    const res = await this.client.post<{ addSuccessOrders?: (string | { orderId?: string; cjOrderId?: string })[]; interceptOrders?: (string | { orderId?: string; cjOrderId?: string })[] } | null>("/shopping/order/addCart", { cjOrderIdList: externalOrderIds });
    const ids = (xs?: (string | { orderId?: string; cjOrderId?: string })[]) => (xs ?? []).map((x) => (typeof x === "string" ? x : x.cjOrderId ?? x.orderId ?? "")).filter(Boolean);
    return { added: ids(res.data?.addSuccessOrders), intercepted: ids(res.data?.interceptOrders) };
  }

  async payOrder(paymentRef: string): Promise<void> {
    await this.client.post<null>("/shopping/pay/payBalanceV2", { shipmentOrderId: paymentRef });
  }

  /** GET /shopping/order/getOrderDetail?orderId: UNSHIPPED, SHIPPED and DELIVERED mean CJ has been paid. */
  async getOrderStatus(externalOrderId: string): Promise<SupplierOrderStatusView | null> {
    const res = await this.client.get<{ orderStatus?: string; trackNumber?: string | null; logisticName?: string | null; trackingUrl?: string | null } | null>(
      `/shopping/order/getOrderDetail?${new URLSearchParams({ orderId: externalOrderId })}`,
    );
    if (!res.data?.orderStatus) return null;
    const status = res.data.orderStatus.toUpperCase();
    return {
      status,
      paid: ["UNSHIPPED", "PENDING", "PROCESSING", "SHIPPED", "DELIVERED"].includes(status),
      trackingNumber: res.data.trackNumber ?? null,
      carrier: res.data.logisticName ?? null,
      trackingUrl: res.data.trackingUrl ?? null,
    };
  }

  async getTracking(externalOrderId: string): Promise<SupplierTracking | null> {
    const v = await this.getOrderStatus(externalOrderId);
    if (!v) return null;
    const status = v.status === "DELIVERED" ? "DELIVERED" : v.status === "SHIPPED" ? "SHIPPED" : v.status === "CANCELLED" || v.status === "TRASH" ? "CANCELLED" : "PENDING";
    return { externalOrderId, status, trackingNumber: v.trackingNumber ?? undefined, carrier: v.carrier ?? undefined } as SupplierTracking;
  }

  /**
   * DELETE /shopping/order/deleteOrder?orderId= (CJ docs, Shopping 1.8). CJ allows it only while the order is CREATED or
   * IN_CART, that is, before it is paid; a paid order has to be cancelled with CJ support instead.
   */
  async cancelOrder(externalOrderId: string): Promise<void> {
    try {
      await this.client.del<string>(`/shopping/order/deleteOrder?${new URLSearchParams({ orderId: externalOrderId })}`);
    } catch (e) {
      throw new SupplierError(`CJ would not delete order ${externalOrderId} (only unpaid orders can be deleted): ${(e as Error).message}`, "cj", false);
    }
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
