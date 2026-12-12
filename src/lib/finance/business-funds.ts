import type { LedgerMode, PrismaClient } from "@prisma/client";
import { balances } from "./ledger";

/**
 * Business money available to pay card-billed suppliers, from the books (never from the owner's personal accounts):
 * the business bank as booked (Stripe payouts in, supplier card charges, owner draws and wallet top-ups out, plus an
 * opening balance the owner recorded), plus the approved operating float in FUNDED_AUTOMATIC mode, less the reserve,
 * less supplier orders already claimed but not yet charged, less checkout holds for card-billed suppliers.
 *
 * Sandbox suppliers use the TEST books; real suppliers the LIVE books, so a Stripe test payment can never fund a
 * real supplier purchase.
 */
export type BusinessFunds = { mode: LedgerMode; bankCents: number; floatCents: number; reserveCents: number; inFlightCents: number; heldCents: number; availableCents: number; fundingMode: string };

type Db = Pick<PrismaClient, "journalLine" | "supplierOrder" | "checkoutReservation" | "automationSettings" | "supplier">;

export async function businessFunds(db: Db, mode: LedgerMode, opts: { excludeSupplierOrderId?: string } = {}): Promise<BusinessFunds> {
  const s = await db.automationSettings.findUnique({ where: { id: "singleton" } });
  const b = await balances(db, mode);
  const cardSuppliers = { fundingType: "CARD_AUTO_BILLING" as const, ...(mode === "TEST" ? { code: "mock" } : { code: { not: "mock" } }) };
  const inFlight = await db.supplierOrder.aggregate({
    where: { status: "PENDING", supplier: cardSuppliers, ...(opts.excludeSupplierOrderId ? { id: { not: opts.excludeSupplierOrderId } } : {}) },
    _sum: { costCents: true },
  });
  const cardIds = (await db.supplier.findMany({ where: cardSuppliers, select: { id: true } })).map((x) => x.id);
  const held = await db.checkoutReservation.aggregate({ where: { status: "ACTIVE", supplierId: { in: cardIds } }, _sum: { supplierCostCents: true, shippingCents: true } });
  const fundingMode = s?.fundingMode ?? "SELF_FUNDING";
  const floatCents = fundingMode === "FUNDED_AUTOMATIC" && s?.fundedFloatApprovedAt ? s.fundedFloatCents : 0;
  const reserveCents = s?.supplierReserveCents ?? 0;
  const inFlightCents = inFlight._sum.costCents ?? 0;
  const heldCents = (held._sum.supplierCostCents ?? 0) + (held._sum.shippingCents ?? 0);
  const bankCents = b.bank;
  return { mode, bankCents, floatCents, reserveCents, inFlightCents, heldCents, availableCents: bankCents + floatCents - reserveCents - inFlightCents - heldCents, fundingMode };
}

/**
 * Told to customers before they pay: when orders are currently waiting for settled sales (self-funding), new orders
 * will ship later than usual. Null when nothing is waiting.
 */
export async function fulfillmentDelayNotice(db: Pick<PrismaClient, "orderEvent" | "automationSettings">, now = new Date()): Promise<string | null> {
  const s = await db.automationSettings.findUnique({ where: { id: "singleton" }, select: { fundingMode: true } });
  if (s?.fundingMode === "FUNDED_AUTOMATIC") return null;
  const waiting = await db.orderEvent.count({ where: { type: "SUPPLIER_HELD", message: { contains: "waiting for business money" }, createdAt: { gte: new Date(now.getTime() - 3 * 86_400_000) }, order: { status: "PAID" } } });
  return waiting ? "Busy right now: new orders may ship 2 to 4 days later than usual while payments clear." : null;
}
