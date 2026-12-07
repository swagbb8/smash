// Renewal processing for subscriptions. THIS FILE NEVER CHARGES A CARD.
//
// Live charging is blocked until the owner approves it. Until then, processDueSubscriptions():
//   - selects due subscriptions with isDueForCharge();
//   - records each due cycle once (SubscriptionRun, unique per subscription and due time);
//   - for test-mode subscriptions only, creates a PENDING_PAYMENT renewal order record that no
//     payment captures, and moves nextRunAt forward;
//   - for every other subscription, records the due item and leaves nextRunAt unchanged so the
//     owner sees it as due when live charging is approved.
// It imports nothing from Stripe and calls no supplier. Nothing schedules it yet: wiring it to a
// job or the worker is a separate, owner-approved step.
import type { PrismaClient } from "@prisma/client";
import { newOrderNumber } from "../payments/orders";
import { isUniqueViolation } from "../db-errors";
import { isDueForCharge, nextRunAfter, type SubStatus } from "./logic";

export interface DueItem {
  subscriptionId: string;
  customerId: string;
  variantId: string;
  interval: number;
  priceCents: number;
  testMode: boolean;
  dueAt: Date;
}

export type CycleOutcome = "RECORDED_NOT_CHARGED" | "TEST_ORDER_PENDING" | "ALREADY_RECORDED";

export interface RenewalReport {
  due: DueItem[];
  outcomes: { subscriptionId: string; outcome: CycleOutcome }[];
  errors: { subscriptionId: string; error: string }[];
}

/** Active subscriptions whose next cycle is due. The query narrows rows; isDueForCharge() decides. */
export async function findDueSubscriptions(db: PrismaClient, now = new Date()): Promise<DueItem[]> {
  const rows = await db.subscription.findMany({
    where: { status: "ACTIVE", nextRunAt: { lte: now } },
    orderBy: { nextRunAt: "asc" },
    take: 500,
  });
  return rows
    .filter((s) => isDueForCharge({ status: s.status as SubStatus, nextRunAt: s.nextRunAt }, now))
    .map((s) => ({
      subscriptionId: s.id,
      customerId: s.customerId,
      variantId: s.variantId,
      interval: s.interval,
      priceCents: s.priceCents,
      testMode: s.testMode,
      dueAt: s.nextRunAt,
    }));
}

/** Records every due cycle without charging anything. Safe to run repeatedly. */
export async function processDueSubscriptions(db: PrismaClient, now = new Date()): Promise<RenewalReport> {
  const due = await findDueSubscriptions(db, now);
  const report: RenewalReport = { due, outcomes: [], errors: [] };
  for (const item of due) {
    try {
      const outcome = await recordDueCycle(db, item);
      report.outcomes.push({ subscriptionId: item.subscriptionId, outcome });
    } catch (e) {
      report.errors.push({ subscriptionId: item.subscriptionId, error: (e as Error).message });
    }
  }
  return report;
}

async function recordDueCycle(db: PrismaClient, item: DueItem): Promise<CycleOutcome> {
  const already = await db.subscriptionRun.findUnique({
    where: { subscriptionId_dueAt: { subscriptionId: item.subscriptionId, dueAt: item.dueAt } },
    select: { id: true },
  });
  if (already) return "ALREADY_RECORDED";

  if (!item.testMode) {
    try {
      await db.subscriptionRun.create({
        data: { subscriptionId: item.subscriptionId, dueAt: item.dueAt, outcome: "RECORDED_NOT_CHARGED" },
      });
    } catch (e) {
      if (isUniqueViolation(e)) return "ALREADY_RECORDED";
      throw e;
    }
    return "RECORDED_NOT_CHARGED";
  }

  // Test mode: the run row, the PENDING order and the next due date commit together or not at all.
  try {
    await db.$transaction(async (tx) => {
      const customer = await tx.customer.findUniqueOrThrow({ where: { id: item.customerId }, select: { id: true, email: true } });
      const variant = await tx.variant.findUniqueOrThrow({ where: { id: item.variantId }, select: { id: true, productId: true } });
      const order = await tx.order.create({
        data: {
          number: newOrderNumber(),
          email: customer.email,
          customerId: customer.id,
          status: "PENDING_PAYMENT",
          subtotalCents: item.priceCents,
          shippingCents: 0,
          totalCents: item.priceCents,
          shippingAddress: {},
          items: {
            create: [{ variantId: variant.id, productId: variant.productId, quantity: 1, unitPriceCents: item.priceCents }],
          },
          events: {
            create: { type: "SUBSCRIPTION", message: `test-mode renewal for subscription ${item.subscriptionId}; not charged` },
          },
        },
        select: { id: true },
      });
      await tx.subscriptionRun.create({
        data: { subscriptionId: item.subscriptionId, dueAt: item.dueAt, outcome: "TEST_ORDER_PENDING", orderId: order.id },
      });
      const moved = await tx.subscription.updateMany({
        where: { id: item.subscriptionId, status: "ACTIVE", nextRunAt: item.dueAt },
        data: { nextRunAt: nextRunAfter(item.dueAt, item.interval) },
      });
      if (moved.count !== 1) throw new Error("subscription changed while its renewal was being recorded");
    });
  } catch (e) {
    if (isUniqueViolation(e)) return "ALREADY_RECORDED";
    throw e;
  }
  return "TEST_ORDER_PENDING";
}
