import type { PrismaClient } from "@prisma/client";
import type { SupplierAdapter } from "../supplier/types";
import { SupplierError } from "../supplier/types";
import { canSubmitSupplierOrder, type ControlState } from "../commerce/controls";

export interface RoutingChoice {
  externalVariantId: string;
  supplierId: string;
  supplierCode: string;
  costCents: number;
  shippingCents: number;
  deliveryDaysMax: number | null;
  score: number;
}

/**
 * Chooses the supplier for each order line: cheapest landed cost among published,
 * in-stock listings, with a reliability weight so a flaky supplier loses ties.
 */
export async function routeVariant(db: PrismaClient, variantId: string, quantity: number): Promise<RoutingChoice | null> {
  const svs = await db.supplierVariant.findMany({
    where: { variantId, stock: { gte: quantity }, listing: { status: "PUBLISHED" } },
    include: { listing: { include: { supplier: { include: { reliability: true } } } } },
  });
  const candidates: RoutingChoice[] = svs
    .filter((sv) => sv.listing.supplier.enabled)
    .map((sv) => {
      const rel = sv.listing.supplier.reliability?.score ?? 0.5;
      const landed = sv.costCents + sv.listing.shippingCents;
      return {
        externalVariantId: sv.externalVariantId,
        supplierId: sv.listing.supplierId,
        supplierCode: sv.listing.supplier.code,
        costCents: sv.costCents,
        shippingCents: sv.listing.shippingCents,
        deliveryDaysMax: sv.listing.deliveryDaysMax,
        // lower is better: landed cost penalised by unreliability (up to +25%)
        score: landed * (1 + (1 - rel) * 0.25),
      };
    })
    .sort((a, b) => a.score - b.score);
  return candidates[0] ?? null;
}

export interface SubmitResult {
  supplierCode: string;
  outcome: "SUBMITTED" | "SKIPPED" | "FAILED";
  reason?: string;
}

/**
 * Submits one order's lines to suppliers. Idempotent: a SupplierOrder row keyed by
 * `${orderId}:${supplierCode}` is created before the supplier call, so a retry can never
 * create a second supplier order.
 */
export async function submitOrderToSuppliers(
  db: PrismaClient,
  orderId: string,
  adapters: Map<string, SupplierAdapter>,
  controls: ControlState,
): Promise<SubmitResult[]> {
  const order = await db.order.findUniqueOrThrow({
    where: { id: orderId },
    include: { items: { include: { variant: true } } },
  });
  if (order.status !== "PAID") return [{ supplierCode: "-", outcome: "SKIPPED", reason: `order status ${order.status}` }];

  // Group lines by chosen supplier.
  type Line = { item: (typeof order.items)[number]; externalVariantId: string };
  const groups = new Map<string, { code: string; supplierId: string; lines: Line[]; cost: number; freight: number }>();
  for (const item of order.items) {
    const choice = await routeVariant(db, item.variantId, item.quantity);
    if (!choice) {
      await db.order.update({ where: { id: orderId }, data: { status: "ON_HOLD" } });
      await db.orderEvent.create({ data: { orderId, type: "ON_HOLD", message: `no in-stock supplier for ${item.variant.sku}` } });
      return [{ supplierCode: "-", outcome: "FAILED", reason: `no supplier for ${item.variant.sku}` }];
    }
    const g = groups.get(choice.supplierCode) ?? { code: choice.supplierCode, supplierId: choice.supplierId, lines: [], cost: 0, freight: 0 };
    g.lines.push({ item, externalVariantId: choice.externalVariantId });
    g.cost += (choice.costCents + choice.shippingCents) * item.quantity;
    g.freight += choice.shippingCents * item.quantity;
    groups.set(choice.supplierCode, g);
  }

  const results: SubmitResult[] = [];
  for (const g of groups.values()) {
    const idempotencyKey = `${orderId}:${g.code}`;
    const existing = await db.supplierOrder.findUnique({ where: { idempotencyKey } });
    const adapter = adapters.get(g.code);

    // Spend gate: today's already-committed supplier cost across all suppliers.
    const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
    const spent = await db.supplierOrder.aggregate({
      _sum: { costCents: true },
      where: { createdAt: { gte: startOfDay }, status: { in: ["SUBMITTED", "CONFIRMED", "SHIPPED"] } },
    });
    const gate = canSubmitSupplierOrder(controls, {
      orderCostCents: g.cost,
      spentTodayCents: spent._sum.costCents ?? 0,
      alreadySubmitted: !!existing && existing.status !== "FAILED",
    });
    if (!gate.allowed) {
      results.push({ supplierCode: g.code, outcome: "SKIPPED", reason: gate.reason });
      await db.orderEvent.create({ data: { orderId, type: "SUPPLIER_HELD", message: `${g.code}: ${gate.reason}` } });
      continue;
    }
    if (!adapter) {
      results.push({ supplierCode: g.code, outcome: "SKIPPED", reason: "adapter not active" });
      continue;
    }

    const so = await db.supplierOrder.upsert({
      where: { idempotencyKey },
      update: { status: "PENDING", lastError: null, costCents: g.cost, shippingCents: g.freight },
      create: { orderId, supplierId: g.supplierId, idempotencyKey, status: "PENDING", costCents: g.cost, shippingCents: g.freight },
    });
    try {
      const addr = order.shippingAddress as Record<string, string>;
      const res = await adapter.createOrder({
        idempotencyKey,
        orderNumber: order.number,
        shipping: {
          countryCode: addr.country ?? "US",
          province: addr.state ?? "",
          city: addr.city ?? "",
          address: `${addr.line1 ?? ""} ${addr.line2 ?? ""}`.trim(),
          zip: addr.postal_code,
          customerName: addr.name ?? "",
          phone: addr.phone,
        },
        items: g.lines.map((l) => ({ externalVariantId: l.externalVariantId, quantity: l.item.quantity })),
        shippingMethod: "Standard",
      });
      await db.supplierOrder.update({
        where: { id: so.id },
        data: { status: res.status === "CONFIRMED" ? "CONFIRMED" : "SUBMITTED", externalOrderId: res.externalOrderId, costCents: res.costCents || g.cost },
      });
      await db.order.update({ where: { id: orderId }, data: { status: "SUBMITTED_TO_SUPPLIER" } });
      results.push({ supplierCode: g.code, outcome: "SUBMITTED" });
    } catch (e) {
      const msg = (e as Error).message;
      await db.supplierOrder.update({ where: { id: so.id }, data: { status: "FAILED", lastError: msg } });
      await db.orderEvent.create({ data: { orderId, type: "SUPPLIER_FAILED", message: `${g.code}: ${msg}` } });
      await db.supplierReliability.upsert({
        where: { supplierId: g.supplierId },
        update: { failureCount: { increment: 1 }, score: 0.45 },
        create: { supplierId: g.supplierId, failureCount: 1, score: 0.45 },
      });
      results.push({ supplierCode: g.code, outcome: "FAILED", reason: e instanceof SupplierError && e.retryable ? `retryable: ${msg}` : msg });
    }
  }
  return results;
}

/**
 * Pulls tracking for every submitted supplier order and updates the customer-facing order status.
 * Suppliers without a verified tracking endpoint throw; those rows are left unchanged and reported.
 */
export async function syncTracking(db: PrismaClient, adapters: Map<string, SupplierAdapter>) {
  const open = await db.supplierOrder.findMany({
    where: { status: { in: ["SUBMITTED", "CONFIRMED", "SHIPPED"] }, externalOrderId: { not: null } },
    include: { supplier: true, order: true },
  });
  const report = { checked: 0, updated: 0, errors: [] as string[] };
  for (const so of open) {
    const adapter = adapters.get(so.supplier.code);
    if (!adapter) continue;
    report.checked++;
    try {
      const t = await adapter.getTracking(so.externalOrderId!);
      if (!t) continue;
      const shipped = t.status === "SHIPPED" || t.status === "DELIVERED";
      await db.supplierOrder.update({
        where: { id: so.id },
        data: { trackingNumber: t.trackingNumber ?? so.trackingNumber, carrier: t.carrier ?? so.carrier, status: shipped ? "SHIPPED" : so.status },
      });
      if (shipped && so.order.status !== "SHIPPED" && so.order.status !== "DELIVERED") {
        await db.order.update({ where: { id: so.orderId }, data: { status: t.status === "DELIVERED" ? "DELIVERED" : "SHIPPED" } });
        await db.orderEvent.create({ data: { orderId: so.orderId, type: "SHIPPED", message: `${so.supplier.code} tracking ${t.trackingNumber ?? "pending"}` } });
      }
      report.updated++;
    } catch (e) {
      report.errors.push(`${so.supplier.code}:${so.externalOrderId} ${(e as Error).message}`);
    }
  }
  return report;
}
