import type { PrismaClient } from "@prisma/client";
import { isUniqueViolation } from "../db-errors";
import { PAID_ORDER_STATUSES } from "../orders/statuses";

export const REVIEW_LIMITS = { rating: [1, 5] as const, titleMax: 120, bodyMax: 2000 };

export interface ReviewDraft {
  rating: unknown;
  title: unknown;
  body: unknown;
}

export type DraftCheck =
  | { ok: true; value: { rating: number; title: string; body: string } }
  | { ok: false; error: string };

export function validateReviewDraft(d: ReviewDraft): DraftCheck {
  const rating = typeof d.rating === "number" ? d.rating : Number(String(d.rating ?? "").trim());
  if (!Number.isInteger(rating) || rating < REVIEW_LIMITS.rating[0] || rating > REVIEW_LIMITS.rating[1]) {
    return { ok: false, error: "Choose a rating from 1 to 5" };
  }
  const title = String(d.title ?? "").trim();
  if (title.length === 0 || title.length > REVIEW_LIMITS.titleMax) {
    return { ok: false, error: `Give your review a title of 1 to ${REVIEW_LIMITS.titleMax} characters` };
  }
  const body = String(d.body ?? "").trim();
  if (body.length === 0 || body.length > REVIEW_LIMITS.bodyMax) {
    return { ok: false, error: `Write 1 to ${REVIEW_LIMITS.bodyMax} characters about the product` };
  }
  return { ok: true, value: { rating, title, body } };
}

export type ReviewResult =
  | { ok: true; reviewId: string }
  | { ok: false; code: "INVALID" | "NOT_PURCHASER" | "DUPLICATE"; error: string };

/**
 * Accepts a review only from a signed-in customer who has a paid order line for this product.
 * Each order line can be reviewed once. The unique orderItemId constraint backs this up under concurrency.
 */
export async function submitReview(
  db: PrismaClient,
  input: { customerId: string; productId: string; rating: unknown; title: unknown; body: unknown },
): Promise<ReviewResult> {
  const check = validateReviewDraft(input);
  if (!check.ok) return { ok: false, code: "INVALID", error: check.error };

  const lines = await db.orderItem.findMany({
    where: { productId: input.productId, order: { customerId: input.customerId, status: { in: [...PAID_ORDER_STATUSES] } } },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  if (lines.length === 0) return { ok: false, code: "NOT_PURCHASER", error: "Only verified purchasers can review this product" };

  const taken = new Set(
    (await db.review.findMany({ where: { orderItemId: { in: lines.map((l) => l.id) } }, select: { orderItemId: true } })).map((r) => r.orderItemId),
  );
  const line = lines.find((l) => !taken.has(l.id));
  if (!line) return { ok: false, code: "DUPLICATE", error: "You have already reviewed this purchase" };

  const customer = await db.customer.findUnique({ where: { id: input.customerId }, select: { name: true } });
  // First name only: the public byline never shows the full name or the email address.
  const authorName = customer?.name?.trim().split(/\s+/)[0] || "Verified buyer";
  try {
    const created = await db.review.create({
      data: {
        productId: input.productId,
        orderItemId: line.id,
        rating: check.value.rating,
        title: check.value.title,
        body: check.value.body,
        authorName,
        verified: true,
        published: true,
      },
      select: { id: true },
    });
    return { ok: true, reviewId: created.id };
  } catch (e) {
    if (isUniqueViolation(e)) return { ok: false, code: "DUPLICATE", error: "You have already reviewed this purchase" };
    throw e;
  }
}

/** Average and count over PUBLISHED reviews only. Hidden reviews never move the average. */
export async function productRating(db: PrismaClient, productId: string): Promise<{ average: number | null; count: number }> {
  const agg = await db.review.aggregate({
    where: { productId, published: true },
    _avg: { rating: true },
    _count: { _all: true },
  });
  const count = agg._count._all;
  return { average: count > 0 ? agg._avg.rating : null, count };
}

/** Owner moderation. Hiding keeps the row and the purchase link; showing it again clears hiddenAt. */
export async function setReviewPublished(db: PrismaClient, reviewId: string, published: boolean, now = new Date()) {
  return db.review.update({
    where: { id: reviewId },
    data: { published, hiddenAt: published ? null : now },
    select: { id: true, productId: true, product: { select: { slug: true } } },
  });
}
