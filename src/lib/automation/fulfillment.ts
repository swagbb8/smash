import { Prisma, type OrderStatus, type PrismaClient } from "@prisma/client";
import { queueDelivered, queueShipped } from "../email/events";
import { raiseOwnerAlert } from "../email/owner-alerts";
import type { SupplierAdapter } from "../supplier/types";
import { SupplierError } from "../supplier/types";
import { canSubmitSupplierOrder, type ControlState } from "../commerce/controls";
import { canTransition, transitionOrder, type OrderDb } from "../payments/order-state";
import { retryDelayMs } from "./backoff";
import { checkOrderLimits, holdOrderForApproval, isApproved } from "./limits";

/** One initial attempt plus three retries. The fourth failure flags the order for the owner. */
export const MAX_SUPPLIER_ATTEMPTS = 4;
export const SUPPLIER_RETRY_BASE_MS = 5 * 60_000;
export const SUPPLIER_RETRY_CAP_MS = 6 * 60 * 60_000;
/** A PENDING row older than this is treated as an interrupted call. createOrder is idempotent, so it is safe to retry. */
export const STALE_PENDING_MS = 15 * 60_000;

const SUBMITTABLE: OrderStatus[] = ["PAID", "ON_HOLD", "SUBMITTED_TO_SUPPLIER"];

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
    // Suspended suppliers (reliability below the owner's threshold) get no new orders; others are used instead.
    .filter((sv) => sv.listing.supplier.enabled && !sv.listing.supplier.reliability?.suspendedAt)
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

export interface SubmitOptions {
  /** Clock for backoff decisions. Defaults to now. Tests pass a later time to skip a wait. */
  now?: Date;
  /** Owner-initiated resubmission: ignores backoff and clears a flag on a failed row. */
  manual?: boolean;
}

class StockRaceLost extends Error {
  constructor(public readonly sku: string) { super(`stock for ${sku} was taken by another order`); }
}

/**
 * After a reservation, a variant with no in-stock published supplier left is taken off sale at once, instead of
 * selling units that do not exist until the next sync.
 */
async function markSoldOutVariants(db: PrismaClient, variantIds: string[]) {
  if (variantIds.length === 0) return;
  await db.$executeRaw`
    UPDATE "Variant" v SET "available" = false
    WHERE v."id" IN (${Prisma.join(variantIds)}) AND v."available" = true AND NOT EXISTS (
      SELECT 1 FROM "SupplierVariant" sv JOIN "SupplierListing" sl ON sl."id" = sv."listingId"
      WHERE sv."variantId" = v."id" AND sv."stock" > 0 AND sl."status" = 'PUBLISHED')`;
}

/** Writes an event unless the same event (type and message) is already on the order. Keeps repeated sweeps quiet. */
async function recordOnce(db: OrderDb, orderId: string, type: string, message: string) {
  const existing = await db.orderEvent.findFirst({ where: { orderId, type, message }, select: { id: true } });
  if (!existing) await db.orderEvent.create({ data: { orderId, type, message } });
}

/**
 * Submits one order's lines to suppliers. Idempotent: a SupplierOrder row keyed by
 * `${orderId}:${supplierCode}` is created before the supplier call, so a retry can never
 * create a second supplier order. A failed row is retried with backoff until MAX_SUPPLIER_ATTEMPTS,
 * then flagged (ATTENTION event) and left for the owner.
 */
export async function submitOrderToSuppliers(
  db: PrismaClient,
  orderId: string,
  adapters: Map<string, SupplierAdapter>,
  controls: ControlState,
  opts: SubmitOptions = {},
): Promise<SubmitResult[]> {
  const now = opts.now ?? new Date();
  const order = await db.order.findUniqueOrThrow({
    where: { id: orderId },
    include: { items: { include: { variant: true } } },
  });
  if (!SUBMITTABLE.includes(order.status)) return [{ supplierCode: "-", outcome: "SKIPPED", reason: `order status ${order.status}` }];

  // Compliance guard: never send a recalled, blocked or held product to a supplier. Orders not yet submitted are held for the owner.
  if (order.status !== "SUBMITTED_TO_SUPPLIER") {
    const unsafe = await db.product.findMany({
      where: { id: { in: order.items.map((i) => i.productId) }, complianceStatus: { in: ["QUARANTINED", "BLOCKED"] } },
      select: { title: true, complianceStatus: true },
    });
    if (unsafe.length) {
      const msg = `compliance hold: ${unsafe.map((u) => `${u.title} (${u.complianceStatus.toLowerCase()})`).join(", ")}; review before fulfilling or refund the customer`;
      await transitionOrder(db, orderId, "ON_HOLD", { type: "ON_HOLD", message: msg });
      return [{ supplierCode: "-", outcome: "SKIPPED", reason: msg }];
    }
  }

  // Group lines by chosen supplier.
  type Line = { item: (typeof order.items)[number]; externalVariantId: string };
  const groups = new Map<string, { code: string; supplierId: string; lines: Line[]; cost: number; freight: number }>();
  for (const item of order.items) {
    const choice = await routeVariant(db, item.variantId, item.quantity);
    if (!choice) {
      const msg = `no in-stock supplier for ${item.variant.sku}`;
      if (order.status === "SUBMITTED_TO_SUPPLIER") {
        // Part of the order is already with suppliers, so it cannot be held. The owner must decide.
        await recordOnce(db, orderId, "ATTENTION", `${msg}; part of this order is already submitted`);
      } else {
        await transitionOrder(db, orderId, "ON_HOLD", { type: "ON_HOLD", message: msg });
      }
      return [{ supplierCode: "-", outcome: "FAILED", reason: `no supplier for ${item.variant.sku}` }];
    }
    const g = groups.get(choice.supplierCode) ?? { code: choice.supplierCode, supplierId: choice.supplierId, lines: [], cost: 0, freight: 0 };
    g.lines.push({ item, externalVariantId: choice.externalVariantId });
    g.cost += (choice.costCents + choice.shippingCents) * item.quantity;
    g.freight += choice.shippingCents * item.quantity;
    groups.set(choice.supplierCode, g);
  }

  // A failed row whose supplier no longer wins routing would never be retried, so flag it for the owner once.
  const keys = [...groups.values()].map((g) => `${orderId}:${g.code}`);
  const superseded = await db.supplierOrder.findMany({
    where: { orderId, status: "FAILED", flaggedAt: null, idempotencyKey: { notIn: keys } },
  });
  for (const s of superseded) {
    await db.supplierOrder.update({ where: { id: s.id }, data: { flaggedAt: now } });
    await recordOnce(db, orderId, "ATTENTION", `supplier order ${s.idempotencyKey} failed and routing has moved; review before resubmitting`);
  }

  // Owner automation limits (spend per order, spend per day, orders per hour). Only for automatic, first-time
  // submissions: an order already partly with suppliers, an owner-approved order and an owner's manual
  // submission are not held here. The hard gates below still apply to all of them.
  const anyExisting = await db.supplierOrder.count({ where: { orderId } });
  if (!opts.manual && order.status !== "SUBMITTED_TO_SUPPLIER" && anyExisting === 0 && !(await isApproved(db, orderId))) {
    const est = [...groups.values()].reduce((n, g) => n + g.cost, 0);
    const decision = await checkOrderLimits(db, est, now);
    if (decision.hold) {
      await holdOrderForApproval(db, orderId, decision, now);
      return [{ supplierCode: "-", outcome: "SKIPPED", reason: `held for owner approval: ${decision.detail}` }];
    }
  }

  const results: SubmitResult[] = [];
  for (const g of groups.values()) {
    const idempotencyKey = `${orderId}:${g.code}`;
    const existing = await db.supplierOrder.findUnique({ where: { idempotencyKey } });
    const stalePending = existing?.status === "PENDING" && existing.updatedAt < new Date(now.getTime() - STALE_PENDING_MS);
    const retryable = existing && (existing.status === "FAILED" || stalePending);
    if (existing && !retryable) {
      results.push({ supplierCode: g.code, outcome: "SKIPPED", reason: "already submitted or in progress" });
      continue;
    }
    if (existing && !opts.manual) {
      if (existing.flaggedAt) {
        results.push({ supplierCode: g.code, outcome: "SKIPPED", reason: `flagged for owner: ${existing.lastError ?? "retries exhausted"}` });
        continue;
      }
      if (existing.nextAttemptAt && existing.nextAttemptAt > now) {
        results.push({ supplierCode: g.code, outcome: "SKIPPED", reason: `retry scheduled after ${existing.nextAttemptAt.toISOString()}` });
        continue;
      }
    }
    const adapter = adapters.get(g.code);

    // Spend gate: today's already-committed supplier cost across all suppliers.
    const startOfDay = new Date(now); startOfDay.setHours(0, 0, 0, 0);
    const spent = await db.supplierOrder.aggregate({
      _sum: { costCents: true },
      where: { createdAt: { gte: startOfDay }, status: { in: ["SUBMITTED", "CONFIRMED", "SHIPPED"] } },
    });
    const gate = canSubmitSupplierOrder(controls, {
      orderCostCents: g.cost,
      spentTodayCents: spent._sum.costCents ?? 0,
      alreadySubmitted: false,
    });
    if (!gate.allowed) {
      results.push({ supplierCode: g.code, outcome: "SKIPPED", reason: gate.reason });
      await recordOnce(db, orderId, "SUPPLIER_HELD", `${g.code}: ${gate.reason}`);
      // A spending limit holding orders back needs the owner's approval to move; other holds (not authorised yet) are routine.
      if (gate.reason.startsWith("exceeds")) {
        const day = now.toISOString().slice(0, 10);
        await raiseOwnerAlert(db, { kind: "spend.limit", dedupeKey: `spend.limit:${g.code}:${gate.reason}:${day}`, subject: "Spending limit reached: orders are on hold", message: `A ${g.code} order was held because it ${gate.reason}. Held orders wait for you: raise the limit in Settings or approve them. Latest held order id: ${orderId}.` }, now);
      }
      continue;
    }
    if (!adapter) {
      results.push({ supplierCode: g.code, outcome: "SKIPPED", reason: "adapter not active" });
      continue;
    }

    // Claim the row before calling the supplier. Only one caller can move it to PENDING, so two workers
    // (or a webhook and a worker) cannot both submit the same supplier order.
    const inProgress = { supplierCode: g.code, outcome: "SKIPPED" as const, reason: "already submitted or in progress" };
    let so: { id: string; attempts: number };
    if (!existing) {
      try {
        // The claim and the stock reservation commit together. Two paid orders racing for a supplier's last unit
        // cannot both reserve it: the conditional decrement succeeds for one and matches nothing for the other.
        so = await db.$transaction(async (tx) => {
          const row = await tx.supplierOrder.create({
            data: { orderId, supplierId: g.supplierId, idempotencyKey, status: "PENDING", costCents: g.cost, shippingCents: g.freight },
            select: { id: true, attempts: true },
          });
          for (const l of g.lines) {
            const n = await tx.$executeRaw`
              UPDATE "SupplierVariant" SET "stock" = "stock" - ${l.item.quantity}
              WHERE "variantId" = ${l.item.variantId} AND "externalVariantId" = ${l.externalVariantId} AND "stock" >= ${l.item.quantity}
                AND "listingId" IN (SELECT "id" FROM "SupplierListing" WHERE "supplierId" = ${g.supplierId})`;
            if (n !== 1) throw new StockRaceLost(l.item.variant.sku);
          }
          return row;
        });
        await markSoldOutVariants(db, g.lines.map((l) => l.item.variantId));
      } catch (e) {
        if (e instanceof StockRaceLost) {
          // Another order took the last unit between routing and reservation. Hold this order for restock.
          const msg = `no in-stock supplier for ${e.sku} (last unit taken by another order)`;
          const cur = await db.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
          if (canTransition(cur.status, "ON_HOLD")) await transitionOrder(db, orderId, "ON_HOLD", { type: "ON_HOLD", message: msg });
          else await recordOnce(db, orderId, "ATTENTION", msg);
          results.push({ supplierCode: g.code, outcome: "FAILED", reason: `no supplier for ${e.sku}` });
          continue;
        }
        if ((e as { code?: string }).code !== "P2002") throw e;
        results.push(inProgress);
        continue;
      }
    } else {
      const retryReset = opts.manual ? { attempts: 0, flaggedAt: null, nextAttemptAt: null } : {};
      const claimed = await db.supplierOrder.updateMany({
        where: {
          id: existing.id,
          OR: [{ status: "FAILED" }, { status: "PENDING", updatedAt: { lt: new Date(now.getTime() - STALE_PENDING_MS) } }],
        },
        data: { status: "PENDING", lastError: null, costCents: g.cost, shippingCents: g.freight, ...retryReset },
      });
      if (claimed.count !== 1) {
        results.push(inProgress);
        continue;
      }
      so = { id: existing.id, attempts: opts.manual ? 0 : existing.attempts };
    }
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
      // The supplier has accepted the order, so record it first. The order move is best effort and never undoes this row.
      await db.$transaction(async (tx) => {
        await tx.supplierOrder.update({
          where: { id: so.id },
          data: {
            status: res.status === "CONFIRMED" ? "CONFIRMED" : "SUBMITTED", externalOrderId: res.externalOrderId, costCents: res.costCents || g.cost, nextAttemptAt: null,
            // Created unpaid: the payment worker (supplier-payments.ts) pays it from the wallet, or the owner does.
            ...(res.paymentRef && adapter.payOrder ? { paymentRef: res.paymentRef, paymentStatus: "UNPAID" as const } : {}),
          },
        });
        const current = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
        if (current.status === "SUBMITTED_TO_SUPPLIER" || canTransition(current.status, "SUBMITTED_TO_SUPPLIER")) {
          await transitionOrder(tx, orderId, "SUBMITTED_TO_SUPPLIER", { type: "SUBMITTED", message: `${g.code} order placed` });
        } else {
          await tx.orderEvent.create({ data: { orderId, type: "ATTENTION", message: `${g.code} order placed while the order was ${current.status}; review` } });
        }
      });
      results.push({ supplierCode: g.code, outcome: "SUBMITTED" });
    } catch (e) {
      const msg = (e as Error).message.slice(0, 500);
      const attempts = so.attempts + 1;
      const exhausted = attempts >= MAX_SUPPLIER_ATTEMPTS;
      const retryAt = new Date(now.getTime() + retryDelayMs(attempts, SUPPLIER_RETRY_BASE_MS, SUPPLIER_RETRY_CAP_MS));
      await db.$transaction(async (tx) => {
        await tx.supplierOrder.update({
          where: { id: so.id },
          data: {
            status: "FAILED",
            lastError: msg,
            attempts,
            nextAttemptAt: exhausted ? null : retryAt,
            flaggedAt: exhausted ? now : null,
          },
        });
        await tx.orderEvent.create({
          data: exhausted
            ? { orderId, type: "ATTENTION", message: `${g.code}: failed ${attempts} times, last error: ${msg}. Needs owner action.` }
            : { orderId, type: "SUPPLIER_FAILED", message: `${g.code}: ${msg} (attempt ${attempts} of ${MAX_SUPPLIER_ATTEMPTS}; next try after ${retryAt.toISOString()})` },
        });
        await tx.supplierReliability.upsert({
          where: { supplierId: g.supplierId },
          update: { failureCount: { increment: 1 }, score: 0.45 },
          create: { supplierId: g.supplierId, failureCount: 1, score: 0.45 },
        });
      });
      results.push({ supplierCode: g.code, outcome: "FAILED", reason: e instanceof SupplierError && e.retryable ? `retryable: ${msg}` : msg });
    }
  }
  return results;
}

/**
 * Worker sweep. Re-submits orders that have a failed (or interrupted) supplier row whose retry time has come.
 * Exhausted rows are not touched here; they were flagged when the last attempt failed.
 */
export async function retryDueSupplierOrders(db: PrismaClient, adapters: Map<string, SupplierAdapter>, controls: ControlState, now = new Date()) {
  const due = await db.supplierOrder.findMany({
    where: {
      flaggedAt: null,
      OR: [
        { status: "FAILED", OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
        { status: "PENDING", updatedAt: { lt: new Date(now.getTime() - STALE_PENDING_MS) } },
      ],
    },
    select: { orderId: true },
    take: 100,
  });
  const orderIds = [...new Set(due.map((d) => d.orderId))];
  const out: { orderId: string; results: SubmitResult[] }[] = [];
  for (const orderId of orderIds) out.push({ orderId, results: await submitOrderToSuppliers(db, orderId, adapters, controls, { now }) });
  return out;
}

/**
 * Pulls tracking for every submitted supplier order and stores the supplier's answer on the row.
 * Only data the supplier returned is stored. Suppliers without a verified tracking endpoint throw;
 * those rows are left unchanged and reported.
 */
export async function syncTracking(db: PrismaClient, adapters: Map<string, SupplierAdapter>, now = new Date()) {
  const open = await db.supplierOrder.findMany({
    where: { status: { in: ["SUBMITTED", "CONFIRMED", "SHIPPED"] }, externalOrderId: { not: null } },
    include: { supplier: true },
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
      await db.$transaction(async (tx) => {
        await tx.supplierOrder.update({
          where: { id: so.id },
          data: {
            trackingNumber: t.trackingNumber ?? so.trackingNumber,
            carrier: t.carrier ?? so.carrier,
            trackingStatus: t.status,
            trackingCheckedAt: now,
            status: shipped ? "SHIPPED" : so.status,
          },
        });
        if (!shipped) return;
        const current = await tx.order.findUniqueOrThrow({ where: { id: so.orderId }, select: { status: true, email: true } });
        // One "shipped" email per supplier shipment, keyed by the shipment, so repeated polls never repeat it.
        if (so.status !== "SHIPPED") await queueShipped(tx, { orderId: so.orderId, supplierOrderId: so.id, email: current.email });
        const notYetShipped = await tx.supplierOrder.count({ where: { orderId: so.orderId, status: { notIn: ["SHIPPED", "CANCELLED"] } } });
        const target: OrderStatus = notYetShipped > 0 ? "PARTIALLY_SHIPPED" : t.status === "DELIVERED" ? "DELIVERED" : "SHIPPED";
        // Tracking can lag behind an owner refund or a later state. Skip any move the state machine refuses.
        if (current.status === target || !canTransition(current.status, target)) return;
        const moved = await transitionOrder(tx, so.orderId, target, { type: "SHIPPED", message: `${so.supplier.code} tracking ${t.trackingNumber ?? "pending"}` });
        if (moved.changed && target === "DELIVERED") await queueDelivered(tx, { orderId: so.orderId, email: current.email });
      });
      report.updated++;
    } catch (e) {
      report.errors.push(`${so.supplier.code}:${so.externalOrderId} ${(e as Error).message}`);
    }
  }
  return report;
}

