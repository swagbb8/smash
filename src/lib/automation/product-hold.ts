import type { Prisma, PrismaClient } from "@prisma/client";
import { raiseAlert, resolveAlerts } from "./alerts";

/**
 * Hides a product from sale (unpublished, variants unavailable) and records why. Idempotent: hiding an already
 * hidden product only refreshes the reason. One deduplicated alert per product.
 */
export async function autoHideProduct(db: PrismaClient, productId: string, reason: string, detail?: Prisma.InputJsonValue, kind = "unprofitable", now = new Date()) {
  const p = await db.product.findUnique({ where: { id: productId }, select: { title: true } });
  if (!p) return;
  await db.$transaction(async (tx) => {
    await tx.productHold.upsert({ where: { productId }, update: { reason, detail, kind }, create: { productId, reason, detail, kind, hiddenAt: now } });
    await tx.product.update({ where: { id: productId }, data: { published: false } });
    await tx.variant.updateMany({ where: { productId }, data: { available: false } });
  });
  await db.auditLog.create({ data: { actor: "worker", action: "product.auto-hide", detail: { productId, kind, reason } } });
  await raiseAlert(db, { kind: "product.auto-hidden", dedupeKey: `product.auto-hidden:${productId}`, subject: p.title, message: `"${p.title}" was hidden from sale: ${reason}. Re-enable it on the Automation page once cost or pricing allows.`, detail: { productId, kind } }, now);
}

/**
 * Owner re-enables a hidden product. It is published again only if it still has a published supplier listing;
 * the next reprice run checks it again and hides it again if it still cannot meet the minimum profit.
 */
export async function reenableProduct(db: PrismaClient, productId: string, actor = "owner") {
  const hold = await db.productHold.findUnique({ where: { productId } });
  if (!hold) return { republished: false, reason: "not hidden by automation" };
  const listings = await db.supplierListing.count({ where: { productId, status: "PUBLISHED" } });
  await db.$transaction(async (tx) => {
    await tx.productHold.delete({ where: { productId } });
    if (listings > 0) {
      await tx.product.update({ where: { id: productId }, data: { published: true } });
      // A variant is sellable again where a published listing still has stock for it.
      const stocked = await tx.supplierVariant.findMany({ where: { stock: { gt: 0 }, listing: { productId, status: "PUBLISHED" } }, select: { variantId: true } });
      await tx.variant.updateMany({ where: { id: { in: stocked.map((s) => s.variantId) } }, data: { available: true } });
    }
  });
  await resolveAlerts(db, `product.auto-hidden:${productId}`);
  await db.auditLog.create({ data: { actor, action: "product.reenable", detail: { productId, previousReason: hold.reason, republished: listings > 0 } } });
  return { republished: listings > 0, reason: listings > 0 ? "published" : "no published supplier listing; it stays hidden until one exists" };
}
