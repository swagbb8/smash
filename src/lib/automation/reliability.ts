import type { PrismaClient } from "@prisma/client";
import { raiseAlert, resolveAlerts } from "./alerts";
import { apiCallStats } from "./rate";
import { getAutomationSettings } from "./limits";

/**
 * Supplier reliability score (0..100) from four measured signals over the last 30 days (API errors: 48 hours,
 * the window the rate counters are kept for):
 *   API error rate           failed supplier calls / calls
 *   failed or rejected orders supplier orders that failed, were cancelled, or needed a retry / orders
 *   late shipments            orders not shipped within lateShipmentDays of submission / orders
 *   out of stock after sale   orders whose supplier error mentions stock / orders
 * score = 100 - (30 x apiErrorRate + 60 x failRate + 40 x lateRate + 60 x outOfStockRate), floored at 0.
 * "Late" uses the supplier order's last update as the ship time, because a dedicated shipped-at time is not
 * stored; it can only over-count lateness for orders updated after shipping.
 */
export interface ReliabilityInputs { apiCalls: number; apiErrors: number; orders: number; failed: number; late: number; outOfStock: number }

export function reliabilityScore(i: ReliabilityInputs): number {
  const rate = (n: number, d: number) => (d > 0 ? Math.min(1, n / d) : 0);
  const penalty = 30 * rate(i.apiErrors, i.apiCalls) + 60 * rate(i.failed, i.orders) + 40 * rate(i.late, i.orders) + 60 * rate(i.outOfStock, i.orders);
  return Math.max(0, Math.round(100 - penalty));
}

const STOCK_ERROR = /out of stock|insufficient (stock|inventory)|sold out|no stock|inventory/i;

export async function measureSupplier(db: PrismaClient, supplierId: string, code: string, lateDays: number, now = new Date()): Promise<ReliabilityInputs> {
  const since = new Date(now.getTime() - 30 * 86_400_000);
  const orders = await db.supplierOrder.findMany({
    where: { supplierId, createdAt: { gte: since }, status: { not: "PENDING" } },
    select: { status: true, attempts: true, lastError: true, createdAt: true, updatedAt: true },
  });
  const lateMs = lateDays * 86_400_000;
  let failed = 0, late = 0, outOfStock = 0;
  for (const o of orders) {
    if (o.status === "FAILED" || o.status === "CANCELLED" || o.attempts > 0) failed++;
    if (o.lastError && STOCK_ERROR.test(o.lastError)) outOfStock++;
    const open = o.status === "SUBMITTED" || o.status === "CONFIRMED";
    if ((open && now.getTime() - o.createdAt.getTime() > lateMs) || (o.status === "SHIPPED" && o.updatedAt.getTime() - o.createdAt.getTime() > lateMs)) late++;
  }
  const api = await apiCallStats(db, code, new Date(now.getTime() - 48 * 3_600_000));
  return { apiCalls: api.calls, apiErrors: api.errors, orders: orders.length, failed, late, outOfStock };
}

/**
 * Recomputes every supplier's score and suspends any supplier below the owner's threshold (with at least
 * supplierMinSample orders, and not overridden by the owner). Suspension is never lifted here.
 */
export async function scoreSuppliers(db: PrismaClient, now = new Date()) {
  const s = await getAutomationSettings(db);
  const suppliers = await db.supplier.findMany({ include: { reliability: true } });
  const out: { code: string; score: number | null; suspended: boolean }[] = [];
  for (const sup of suppliers) {
    const m = await measureSupplier(db, sup.id, sup.code, s.lateShipmentDays, now);
    const enough = m.orders >= s.supplierMinSample || m.apiCalls >= 100;
    const score = enough ? reliabilityScore(m) : null;
    await db.supplierReliability.upsert({
      where: { supplierId: sup.id },
      update: { scorePct: score, score: score === null ? undefined : score / 100, ordersCount: m.orders, failureCount: m.failed, onTimeCount: Math.max(0, m.orders - m.late), apiCalls: m.apiCalls, apiErrors: m.apiErrors, lateShipments: m.late, outOfStockAfterSale: m.outOfStock, computedAt: now },
      create: { supplierId: sup.id, scorePct: score, score: score === null ? 0.5 : score / 100, ordersCount: m.orders, failureCount: m.failed, onTimeCount: Math.max(0, m.orders - m.late), apiCalls: m.apiCalls, apiErrors: m.apiErrors, lateShipments: m.late, outOfStockAfterSale: m.outOfStock, computedAt: now },
    });
    let suspended = !!sup.reliability?.suspendedAt;
    if (!suspended && score !== null && m.orders >= s.supplierMinSample && score < s.supplierSuspendBelowScore) {
      if (sup.reliability?.overrideAt) {
        await raiseAlert(db, { kind: "supplier.low-score", severity: "warning", dedupeKey: `supplier.low-score:${sup.code}`, subject: sup.name, message: `${sup.name} scores ${score}/100 (below ${s.supplierSuspendBelowScore}) but you kept it active, so it was not suspended.` }, now);
      } else {
        await suspendSupplier(db, sup.id, `reliability score ${score}/100 is below the ${s.supplierSuspendBelowScore} threshold (${m.failed} failed, ${m.late} late, ${m.outOfStock} out of stock of ${m.orders} orders; ${m.apiErrors}/${m.apiCalls} API errors)`, "system", now);
        suspended = true;
      }
    }
    out.push({ code: sup.code, score, suspended });
  }
  return out;
}

/**
 * Suspends a supplier: no imports, no new order routing, and its listings are taken off sale (a product that has
 * another in-stock supplier keeps selling through that one). Logged and alerted.
 */
export async function suspendSupplier(db: PrismaClient, supplierId: string, reason: string, actor = "system", now = new Date()) {
  const sup = await db.supplier.findUniqueOrThrow({ where: { id: supplierId } });
  await db.supplierReliability.upsert({ where: { supplierId }, update: { suspendedAt: now, suspendedReason: reason }, create: { supplierId, suspendedAt: now, suspendedReason: reason } });
  const listings = await db.supplierListing.findMany({ where: { supplierId, status: "PUBLISHED" }, select: { id: true, productId: true } });
  await db.supplierListing.updateMany({ where: { id: { in: listings.map((l) => l.id) } }, data: { status: "UNPUBLISHED", rawPayload: { reasons: ["supplier suspended"] } } });
  for (const productId of new Set(listings.map((l) => l.productId))) {
    const remaining = await db.supplierListing.count({ where: { productId, status: "PUBLISHED" } });
    if (remaining === 0) {
      await db.product.update({ where: { id: productId }, data: { published: false } });
      await db.variant.updateMany({ where: { productId }, data: { available: false } });
    }
  }
  await db.auditLog.create({ data: { actor, action: "supplier.suspend", detail: { supplier: sup.code, reason, listingsUnpublished: listings.length } } });
  await raiseAlert(db, { kind: "supplier.suspended", severity: "needs_attention", dedupeKey: `supplier.suspended:${sup.code}`, subject: sup.name, message: `${sup.name} was suspended: ${reason}. It gets no imports or new orders and ${listings.length} listing(s) were taken off sale. It is never re-activated automatically; lift the suspension on the Automation page if you want to keep using it.` }, now);
}

/**
 * Owner override: lifts a suspension and keeps the supplier active even if its score stays low (until the owner
 * clears the override). Listings taken off sale by the suspension are restored and re-checked by the next sync.
 */
export async function liftSuspension(db: PrismaClient, supplierId: string, note: string, actor = "owner", now = new Date()) {
  const sup = await db.supplier.findUniqueOrThrow({ where: { id: supplierId } });
  await db.supplierReliability.upsert({ where: { supplierId }, update: { suspendedAt: null, suspendedReason: null, overrideAt: now, overrideNote: note.slice(0, 500) }, create: { supplierId, overrideAt: now, overrideNote: note.slice(0, 500) } });
  const listings = await db.supplierListing.findMany({ where: { supplierId, status: "UNPUBLISHED" }, select: { id: true, productId: true, rawPayload: true } });
  const restore = listings.filter((l) => JSON.stringify(l.rawPayload ?? {}).includes("supplier suspended"));
  await db.supplierListing.updateMany({ where: { id: { in: restore.map((l) => l.id) } }, data: { status: "PUBLISHED", lastCheckedAt: null, rawPayload: { reasons: [] } } });
  for (const productId of new Set(restore.map((l) => l.productId))) {
    if (await db.productHold.findUnique({ where: { productId } })) continue; // hidden for another reason
    await db.product.update({ where: { id: productId }, data: { published: true } });
    const stocked = await db.supplierVariant.findMany({ where: { stock: { gt: 0 }, listing: { productId, status: "PUBLISHED" } }, select: { variantId: true } });
    await db.variant.updateMany({ where: { id: { in: stocked.map((s) => s.variantId) } }, data: { available: true } });
  }
  await resolveAlerts(db, `supplier.suspended:${sup.code}`, now);
  await db.auditLog.create({ data: { actor, action: "supplier.unsuspend", detail: { supplier: sup.code, note, listingsRestored: restore.length } } });
  return { restored: restore.length };
}

/** Owner clears the override: automatic suspension applies again from the next scoring run. */
export async function clearSuspensionOverride(db: PrismaClient, supplierId: string, actor = "owner") {
  const sup = await db.supplier.findUniqueOrThrow({ where: { id: supplierId } });
  await db.supplierReliability.update({ where: { supplierId }, data: { overrideAt: null, overrideNote: null } });
  await db.auditLog.create({ data: { actor, action: "supplier.override-cleared", detail: { supplier: sup.code } } });
}
