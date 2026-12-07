import type { PrismaClient } from "@prisma/client";
import { PAID_ORDER_STATUSES } from "../orders/statuses";

export const TREND_WINDOW_DAYS = 14;
export const TREND_HALF_LIFE_DAYS = 3;

const DAY_MS = 86_400_000;

export interface SaleLine {
  productId: string;
  quantity: number;
  /** When the order was paid (its createdAt). */
  paidAt: Date;
}

/**
 * Pure. Each unit sold counts for 1 when sold now and halves every TREND_HALF_LIFE_DAYS.
 * Sales older than TREND_WINDOW_DAYS are ignored. Sales dated in the future count as today.
 */
export function scoreSales(
  sales: SaleLine[],
  now: Date,
  opts: { windowDays?: number; halfLifeDays?: number } = {},
): Map<string, number> {
  const windowMs = (opts.windowDays ?? TREND_WINDOW_DAYS) * DAY_MS;
  const halfLifeMs = (opts.halfLifeDays ?? TREND_HALF_LIFE_DAYS) * DAY_MS;
  const scores = new Map<string, number>();
  for (const s of sales) {
    const age = now.getTime() - s.paidAt.getTime();
    if (age > windowMs) continue;
    const weight = Math.pow(0.5, Math.max(0, age) / halfLifeMs);
    scores.set(s.productId, (scores.get(s.productId) ?? 0) + s.quantity * weight);
  }
  return scores;
}

/** Pure. Product ids ordered by score, highest first; equal scores ordered by id for a stable result. */
export function rankByTrend(scores: Map<string, number>): string[] {
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([id]) => id);
}

/**
 * Recomputes Product.trendScore from recent PAID order items. Products with no recent sales are
 * reset to 0. Writes only Product.trendScore; never touches orders or stock.
 */
export async function refreshTrendScores(db: PrismaClient, now = new Date()): Promise<{ scored: number; cleared: number }> {
  const since = new Date(now.getTime() - TREND_WINDOW_DAYS * DAY_MS);
  const rows = await db.orderItem.findMany({
    where: { order: { status: { in: [...PAID_ORDER_STATUSES] }, createdAt: { gte: since } } },
    select: { productId: true, quantity: true, order: { select: { createdAt: true } } },
  });
  const scores = scoreSales(
    rows.map((r) => ({ productId: r.productId, quantity: r.quantity, paidAt: r.order.createdAt })),
    now,
  );
  const ids = [...scores.keys()];
  const cleared = await db.$transaction(async (tx) => {
    const reset = await tx.product.updateMany({
      where: { trendScore: { not: 0 }, id: { notIn: ids } },
      data: { trendScore: 0 },
    });
    for (const [id, score] of scores) {
      await tx.product.updateMany({ where: { id }, data: { trendScore: Math.round(score * 1000) / 1000 } });
    }
    return reset.count;
  });
  return { scored: ids.length, cleared };
}
