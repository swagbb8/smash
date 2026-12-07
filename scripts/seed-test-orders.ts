// Adds a handful of clearly-labelled TEST orders (and one review) to the dev database so the owner dashboard pages
// render real rows during browser tests. Idempotent: rows are keyed by order number "SM-TEST-*".
// Usage: DATABASE_URL=... npx tsx scripts/seed-test-orders.ts
import { PrismaClient, type OrderStatus } from "@prisma/client";

const db = new PrismaClient();
const STATUSES: OrderStatus[] = ["PENDING_PAYMENT", "PAID", "SUBMITTED_TO_SUPPLIER", "SHIPPED", "DELIVERED", "PARTIALLY_REFUNDED", "FAILED"];

async function main() {
  const variants = await db.variant.findMany({ take: 3, orderBy: { id: "asc" } });
  if (variants.length === 0) throw new Error("Seed products first: npx tsx scripts/seed.ts 120");
  let i = 0;
  for (const status of STATUSES) {
    const v = variants[i % variants.length];
    const number = `SM-TEST-${String(++i).padStart(4, "0")}`;
    const subtotal = v.priceCents * 2;
    const order = await db.order.upsert({
      where: { number },
      update: {},
      create: {
        number, email: `test-buyer-${i}@example.com`, status,
        subtotalCents: subtotal, shippingCents: 599, totalCents: subtotal + 599,
        refundedCents: status === "PARTIALLY_REFUNDED" ? 500 : 0,
        shippingAddress: { line1: "1 Test St", city: "Wheaton", state: "IL", postal_code: "60187", country: "US", name: "TEST BUYER" },
        items: { create: [{ variantId: v.id, productId: v.productId, quantity: 2, unitPriceCents: v.priceCents }] },
        events: { create: [{ type: status, message: "TEST ORDER (browser test data, not a real sale)" }] },
      },
      include: { items: true },
    });
    if (status === "DELIVERED") {
      await db.review.upsert({
        where: { orderItemId: order.items[0].id },
        update: {},
        create: { productId: v.productId, orderItemId: order.items[0].id, rating: 4, title: "TEST review", body: "Browser test data.", authorName: "Verified buyer" },
      });
    }
  }
  console.log(`seeded ${STATUSES.length} TEST orders`);
}
main().finally(() => db.$disconnect());
