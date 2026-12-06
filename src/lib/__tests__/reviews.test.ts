import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient, type OrderStatus } from "@prisma/client";
import { submitReview, productRating, setReviewPublished, validateReviewDraft } from "../reviews/service";

const db = new PrismaClient();
beforeAll(async () => { await db.$connect(); });
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => {
  await db.$executeRawUnsafe(`TRUNCATE "Review","OrderItem","OrderEvent","Order","WishlistItem","Variant","Product","Category","Customer","CustomerSession","AuditLog" RESTART IDENTITY CASCADE`);
});

let n = 0;
async function product(slug = `p-${++n}`) {
  const p = await db.product.create({ data: { slug, title: slug, dedupeKey: slug, published: true, imageUrls: [] } });
  const v = await db.variant.create({ data: { productId: p.id, sku: `SKU-${slug}`, optionLabel: "Std", priceCents: 1500, available: true } });
  return { productId: p.id, variantId: v.id };
}

async function customer(name: string | null = "Ash Kibbe") {
  return db.customer.create({ data: { email: `c${++n}@example.com`, name } });
}

/** One order with one line for the product. */
async function orderFor(customerId: string, productId: string, variantId: string, status: OrderStatus = "PAID", lines = 1) {
  return db.order.create({
    data: {
      number: `SM-TEST-${++n}`,
      email: "buyer@example.com",
      customerId,
      status,
      subtotalCents: 1500 * lines,
      totalCents: 1500 * lines,
      shippingAddress: {},
      items: { create: Array.from({ length: lines }, () => ({ variantId, productId, quantity: 1, unitPriceCents: 1500 })) },
    },
  });
}

const good = { rating: 5, title: "Great", body: "Works as described." };

describe("review draft validation", () => {
  it("accepts whole ratings from 1 to 5 and rejects everything else", () => {
    expect(validateReviewDraft({ ...good, rating: 1 }).ok).toBe(true);
    expect(validateReviewDraft({ ...good, rating: "5" }).ok).toBe(true);
    expect(validateReviewDraft({ ...good, rating: 0 }).ok).toBe(false);
    expect(validateReviewDraft({ ...good, rating: 6 }).ok).toBe(false);
    expect(validateReviewDraft({ ...good, rating: 3.5 }).ok).toBe(false);
    expect(validateReviewDraft({ ...good, rating: "" }).ok).toBe(false);
  });
  it("requires a title and a body", () => {
    expect(validateReviewDraft({ ...good, title: "   " }).ok).toBe(false);
    expect(validateReviewDraft({ ...good, body: "" }).ok).toBe(false);
    expect(validateReviewDraft({ ...good, title: "x".repeat(121) }).ok).toBe(false);
  });
});

describe("only verified purchasers can review", () => {
  it("rejects a customer who never bought the product", async () => {
    const { productId } = await product();
    const c = await customer();
    const r = await submitReview(db, { customerId: c.id, productId, ...good });
    expect(r).toMatchObject({ ok: false, code: "NOT_PURCHASER" });
    expect(await db.review.count()).toBe(0);
  });

  it("rejects an order that is not paid (still awaiting payment)", async () => {
    const { productId, variantId } = await product();
    const c = await customer();
    await orderFor(c.id, productId, variantId, "PENDING_PAYMENT");
    expect(await submitReview(db, { customerId: c.id, productId, ...good })).toMatchObject({ ok: false, code: "NOT_PURCHASER" });
  });

  it("rejects a refunded order", async () => {
    const { productId, variantId } = await product();
    const c = await customer();
    await orderFor(c.id, productId, variantId, "REFUNDED");
    expect(await submitReview(db, { customerId: c.id, productId, ...good })).toMatchObject({ ok: false, code: "NOT_PURCHASER" });
  });

  it("rejects a buyer of a different product", async () => {
    const a = await product();
    const b = await product();
    const c = await customer();
    await orderFor(c.id, a.productId, a.variantId, "PAID");
    expect(await submitReview(db, { customerId: c.id, productId: b.productId, ...good })).toMatchObject({ ok: false, code: "NOT_PURCHASER" });
  });

  it("accepts a paid purchaser, and records the first name only as the byline", async () => {
    const { productId, variantId } = await product();
    const c = await customer("Ash Kibbe");
    await orderFor(c.id, productId, variantId, "PAID");
    const r = await submitReview(db, { customerId: c.id, productId, ...good });
    expect(r.ok).toBe(true);
    const row = await db.review.findFirstOrThrow({ where: { productId } });
    expect(row).toMatchObject({ rating: 5, title: "Great", verified: true, published: true, authorName: "Ash" });
  });

  it("accepts a purchaser whose order has since shipped", async () => {
    const { productId, variantId } = await product();
    const c = await customer(null);
    await orderFor(c.id, productId, variantId, "SHIPPED");
    const r = await submitReview(db, { customerId: c.id, productId, ...good });
    expect(r).toMatchObject({ ok: true });
    expect((await db.review.findFirstOrThrow({ where: { productId } })).authorName).toBe("Verified buyer");
  });
});

describe("one review per order line", () => {
  it("rejects a second review for the same order line", async () => {
    const { productId, variantId } = await product();
    const c = await customer();
    await orderFor(c.id, productId, variantId, "PAID");
    expect((await submitReview(db, { customerId: c.id, productId, ...good })).ok).toBe(true);
    expect(await submitReview(db, { customerId: c.id, productId, ...good })).toMatchObject({ ok: false, code: "DUPLICATE" });
    expect(await db.review.count()).toBe(1);
  });

  it("lets a buyer review each of two separate order lines once, then refuses", async () => {
    const { productId, variantId } = await product();
    const c = await customer();
    await orderFor(c.id, productId, variantId, "PAID", 2);
    expect((await submitReview(db, { customerId: c.id, productId, ...good })).ok).toBe(true);
    expect((await submitReview(db, { customerId: c.id, productId, ...good })).ok).toBe(true);
    expect(await submitReview(db, { customerId: c.id, productId, ...good })).toMatchObject({ code: "DUPLICATE" });
    expect(await db.review.count()).toBe(2);
  });

  it("the database refuses a second review with the same orderItemId even if the check were bypassed", async () => {
    const { productId, variantId } = await product();
    const c = await customer();
    const order = await orderFor(c.id, productId, variantId, "PAID");
    const item = await db.orderItem.findFirstOrThrow({ where: { orderId: order.id } });
    await db.review.create({ data: { productId, orderItemId: item.id, rating: 4, authorName: "x" } });
    await expect(db.review.create({ data: { productId, orderItemId: item.id, rating: 2, authorName: "y" } })).rejects.toBeTruthy();
  });
});

describe("averages count only published reviews", () => {
  it("excludes hidden reviews from the average and count, and includes them again when shown", async () => {
    const { productId, variantId } = await product();
    const reviews = await Promise.all([1, 2, 3].map(async () => {
      const c = await customer(null);
      await orderFor(c.id, productId, variantId, "PAID");
      return c;
    }));
    const ids: string[] = [];
    for (const [i, rating] of [5, 4, 1].entries()) {
      const c = reviews[i];
      const r = await submitReview(db, { customerId: c.id, productId, rating, title: `t${i}`, body: "b" });
      if (!r.ok) throw new Error("setup review failed");
      ids.push(r.reviewId);
    }
    expect(await productRating(db, productId)).toEqual({ average: 10 / 3, count: 3 });

    await setReviewPublished(db, ids[2], false); // hide the 1-star review
    expect(await productRating(db, productId)).toEqual({ average: 4.5, count: 2 });
    expect((await db.review.findUniqueOrThrow({ where: { id: ids[2] } })).hiddenAt).not.toBeNull();

    await setReviewPublished(db, ids[2], true);
    expect(await productRating(db, productId)).toEqual({ average: 10 / 3, count: 3 });
    expect((await db.review.findUniqueOrThrow({ where: { id: ids[2] } })).hiddenAt).toBeNull();
  });

  it("reports no average when every review is hidden", async () => {
    const { productId, variantId } = await product();
    const c = await customer();
    await orderFor(c.id, productId, variantId, "PAID");
    const r = await submitReview(db, { customerId: c.id, productId, ...good });
    if (!r.ok) throw new Error("setup");
    await setReviewPublished(db, r.reviewId, false);
    expect(await productRating(db, productId)).toEqual({ average: null, count: 0 });
  });
});
