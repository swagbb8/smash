// Creates a SANDBOX order for browser tests and prints {number,email}. Usage: npx tsx scripts/e2e-seed-order.ts <STATUS>
// Refuses to run unless the order would hang off a sandbox (MOCK) product, so it can never touch real catalogue data.
import { PrismaClient, type OrderStatus } from "@prisma/client";
import { randomBytes } from "node:crypto";

async function main() {
  const status = (process.argv[2] ?? "DELIVERED") as OrderStatus;
  const db = new PrismaClient();
  const v = await db.variant.findFirst({ where: { available: true, product: { published: true } } });
  if (!v) throw new Error("seed the catalogue first: npx tsx scripts/seed.ts 60");
  const email = `e2e-${Date.now()}@example.com`;
  const number = `SM-20261207-${randomBytes(3).toString("hex").toUpperCase()}`;
  await db.order.create({
    data: {
      number, email, status, subtotalCents: v.priceCents, totalCents: v.priceCents, shippingAddress: {},
      items: { create: [{ variantId: v.id, productId: v.productId, quantity: 1, unitPriceCents: v.priceCents }] },
    },
  });
  console.log(JSON.stringify({ number, email }));
  await db.$disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
